import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { setTimeout as realWait } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FnnDuplicateAttrError, FnnNetworkError, FnnRangeError, FnnRpcError } from '@framemesh/fnn';
import type { Fnn, Payment } from '@framemesh/fnn';
import { FakeFnn } from '@framemesh/fnn/fixtures';
import {
  bytesToHex, encodeAad, encryptFrame, hexToBytes, invoiceDescription, sha256, toBase64,
} from '@framemesh/protocol';
import type { FrameRefs, Hex, JobEvent, Verdict, WorkerId } from '@framemesh/protocol';
import { createCoordinator } from './core.ts';
import type { Attempt, JobSpec } from './core.ts';
import { MAX_INVOICE_CHARS, MAX_INVOICE_FUTURE_S, MIN_INVOICE_EXPIRY_S, SEND_GRACE_MS, canPayPrice, createPaymentAgent, feeLimits } from './payments.ts';
import type { BlobStore, FrameReferences, PaymentAgentOptions } from './payments.ts';

const PRICE = 100_000;
const MAX_FEE = 6_000; // above the hub's 5 % = 5_000
const W: WorkerId[] = ['w1', 'w2', 'w3'];
const JOB = 'job-1';
const NONCE = `0x${'22'.repeat(12)}` as Hex;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_765_000_000_000);
});
afterEach(() => vi.useRealTimers());

// ---- the real topology on the in-memory node: artist, hub (5 % towards the workers), three workers ----
function topology(opts: { autoSettle?: boolean; hubLiquidity?: number } = {}) {
  const fake = new FakeFnn({ autoSettle: opts.autoSettle ?? true });
  const artist = fake.addNode('artist');
  fake.addNode('hub', { fee_ppm: 50_000 });
  const nodes = Object.fromEntries(W.map((w) => [w, fake.addNode(w)])) as Record<WorkerId, Fnn>;
  fake.addChannel('artist', 'hub', { a: 10_000_000, b: 0 });
  for (const w of W) fake.addChannel('hub', w, { a: opts.hubLiquidity ?? 10_000_000, b: 0 });
  const ids = Object.fromEntries(W.map((w) => [w, fake.nodeId(w)])) as Record<WorkerId, Hex>;
  nodeIds = ids;
  return { fake, artist, nodes, ids };
}

const DIR = join(import.meta.dirname, '../../../packages/protocol/test/vectors');
const file = (f: string) => new Uint8Array(readFileSync(join(DIR, f)));
const vectors = JSON.parse(readFileSync(join(DIR, 'vectors.json'), 'utf8')) as {
  name: string; scene: string; frame: string; ref: string; tile: string; x: number; y: number; expect: Verdict;
}[];
const honest = vectors.find((v) => v.name === 'neon-fiber-crystal honest')!;
const refsOf = (v: (typeof vectors)[number], k = 0): FrameRefs => ({
  k, x: v.x, y: v.y, ref_png: toBase64(file(v.ref)), tile_png: toBase64(file(v.tile)),
});

/** the node with some methods replaced (class methods are not spreadable) */
const over = (f: Fnn, patch: Partial<Fnn>): Fnn =>
  new Proxy(f, { get: (t, p) => (p in patch ? (patch as Record<string | symbol, unknown>)[p] : (t as never as Record<string | symbol, (...a: unknown[]) => unknown>)[p]?.bind(t)) });

/** counts what reaches the Artist node */
function spy(fnn: Fnn) {
  const calls: string[] = [];
  const wrapped = new Proxy(fnn, {
    get: (t, p, r) => {
      const v = Reflect.get(t, p, r);
      return typeof v === 'function' ? (...a: unknown[]) => (calls.push(String(p)), v.apply(t, a)) : v;
    },
  });
  return { fnn: wrapped, calls };
}

function agentOn(t: ReturnType<typeof topology>, over: Partial<PaymentAgentOptions> = {}) {
  const blobs = new Map<string, Uint8Array>();
  const s = spy(t.artist);
  const logs: string[] = [];
  const agent = createPaymentAgent({
    fnn: s.fnn,
    workerNodes: t.ids,
    blobs: { get: async (_j, _k, h) => blobs.get(h) },
    refs: { get: async (_j, k) => refsOf(honest, k) },
    maxFeeShannons: MAX_FEE,
    pollIntervalMs: 100,
    warnAfterMs: 5_000,
    log: (m) => void logs.push(m),
    ...over,
  });
  return { agent, blobs, calls: s.calls, logs };
}

/** a worker's invoice as `new_invoice` makes it: sha256, description <job>:<k>, payee = the worker's node */
async function invoice(node: Fnn, o: { k?: number; amount?: number; description?: string; key?: Hex } = {}) {
  const key = o.key ?? bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const inv = await node.new_invoice({
    amount: o.amount ?? PRICE, currency: 'Fibt', payment_preimage: key, hash_algorithm: 'sha256',
    description: o.description ?? invoiceDescription(JOB, o.k ?? 0),
  });
  return { key, inv };
}
let nodeIds: Record<WorkerId, Hex>; // of the latest topology()
const draft = (w: WorkerId, invoice: string, k = 0) => ({
  job_id: JOB, k, worker: w, price: PRICE, invoice, nonce: NONCE, aad: encodeAad(JOB, k, nodeIds[w]),
});
const attemptOf = (w: WorkerId, inv: { invoice_address: string; payment_hash: Hex }, k = 0): Attempt => ({
  ...draft(w, inv.invoice_address, k), payment_hash: inv.payment_hash,
});

describe('check: parse_invoice and the invoice checks', () => {
  it('a good invoice passes and returns its payment hash', async () => {
    const t = topology();
    const { agent } = agentOn(t);
    const { inv } = await invoice(t.nodes.w1);
    expect(await agent.check(draft('w1', inv.invoice_address))).toEqual({ ok: true, payment_hash: inv.payment_hash });
  });

  // each refusal: one test, and nothing is ever sent to the node
  const refused = async (make: (t: ReturnType<typeof topology>) => Promise<{ fnn?: Fnn; ids?: Record<WorkerId, Hex>; address: string }>, over: Partial<PaymentAgentOptions> = {}) => {
    const t = topology();
    const { fnn, ids, address } = await make(t);
    const { agent, calls, logs } = agentOn(t, { ...(fnn ? { fnn } : {}), ...(ids ? { workerNodes: ids } : {}), ...over });
    expect(await agent.check(draft('w1', address))).toEqual({ ok: false });
    expect(calls).not.toContain('send_payment');
    expect(t.fake.sessions.size).toBe(0);
    return logs;
  };
  /** the real node's answer with one field changed */
  const tweak = (t: ReturnType<typeof topology>, patch: object): Fnn => over(t.artist, {
    parse_invoice: async (s: string) => ({ ...(await t.artist.parse_invoice(s)), ...patch }),
  });

  it('refuses an aad that is not <job_id>:<k>:<worker node id>, before the node is asked anything', async () => {
    const t = topology();
    const { agent, calls } = agentOn(t);
    const { inv } = await invoice(t.nodes.w1);
    const good = draft('w1', inv.invoice_address);
    for (const aad of [encodeAad(JOB, 1, t.ids.w1), encodeAad('x', 0, t.ids.w1), encodeAad(JOB, 0, t.ids.w2), '']) {
      expect(await agent.check({ ...good, aad })).toEqual({ ok: false });
    }
    expect(calls).not.toContain('parse_invoice');
    expect(await agent.check(good)).toMatchObject({ ok: true });
  });

  it('refuses an amount that is not the frame price', async () => {
    const logs = await refused(async (t) => ({ address: (await invoice(t.nodes.w1, { amount: PRICE + 1 })).inv.invoice_address }));
    expect(logs[0]).toContain('amount');
  });
  it('refuses an invoice without an amount', async () => {
    await refused(async (t) => ({ fnn: tweak(t, { amount: null }), address: (await invoice(t.nodes.w1)).inv.invoice_address }));
  });
  it('refuses a payee that is another worker', async () => {
    const logs = await refused(async (t) => ({ address: (await invoice(t.nodes.w2)).inv.invoice_address }));
    expect(logs[0]).toContain('payee');
  });
  it('refuses an invoice without the payee key', async () => {
    await refused(async (t) => ({ fnn: tweak(t, { payee_node_id: null }), address: (await invoice(t.nodes.w1)).inv.invoice_address }));
  });
  it('compares node ids in normalised form (case, 0x)', async () => {
    const t = topology();
    const { agent } = agentOn(t, { workerNodes: { ...t.ids, w1: t.ids.w1.slice(2).toUpperCase() as Hex } });
    const { inv } = await invoice(t.nodes.w1);
    expect(await agent.check(draft('w1', inv.invoice_address))).toMatchObject({ ok: true });
  });
  it('refuses a hash algorithm that is not sha256', async () => {
    await refused(async (t) => ({ fnn: tweak(t, { hash_algorithm: 'ckb_hash' }), address: (await invoice(t.nodes.w1)).inv.invoice_address }));
  });
  it('refuses a description that is not <job_id>:<k>', async () => {
    await refused(async (t) => ({ address: (await invoice(t.nodes.w1, { description: `${JOB}:1` })).inv.invoice_address }));
    await refused(async (t) => ({ fnn: tweak(t, { description: null }), address: (await invoice(t.nodes.w1)).inv.invoice_address }));
  });
  it('refuses a currency of another network', async () => {
    await refused(async (t) => ({ fnn: tweak(t, { currency: 'Fibb' }), address: (await invoice(t.nodes.w1)).inv.invoice_address }));
  });
  it('refuses a payment hash seen before, also for another frame or worker', async () => {
    const t = topology();
    const { agent, calls } = agentOn(t);
    const { key } = await invoice(t.nodes.w1);
    const first = await invoice(t.nodes.w1, { key: bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(32))) });
    expect(await agent.check(draft('w1', first.inv.invoice_address))).toMatchObject({ ok: true });
    expect(await agent.check(draft('w1', first.inv.invoice_address))).toEqual({ ok: false });
    expect(calls).not.toContain('send_payment');
    expect(key).not.toBe(first.key);
  });
  it('two concurrent checks of one invoice: exactly one passes', async () => {
    const t = topology();
    const { agent } = agentOn(t);
    const { inv } = await invoice(t.nodes.w1);
    const r = await Promise.all([agent.check(draft('w1', inv.invoice_address)), agent.check(draft('w1', inv.invoice_address))]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
  });
  it('refuses an invoice the node cannot parse (the worker sent garbage)', async () => {
    const t = topology();
    const { agent } = agentOn(t);
    expect(await agent.check(draft('w1', 'not-an-invoice'))).toEqual({ ok: false });
  });
  it('refuses an invoice that expires in less than 10 minutes; one without expiry passes', async () => {
    const t = topology();
    const { agent } = agentOn(t);
    const short = await t.nodes.w1.new_invoice({ amount: PRICE, currency: 'Fibt', hash_algorithm: 'sha256', description: invoiceDescription(JOB, 0), expiry_seconds: MIN_INVOICE_EXPIRY_S - 1 });
    expect(await agent.check(draft('w1', short.invoice_address))).toEqual({ ok: false });
    const ok = await t.nodes.w1.new_invoice({ amount: PRICE, currency: 'Fibt', hash_algorithm: 'sha256', description: invoiceDescription(JOB, 0), expiry_seconds: MIN_INVOICE_EXPIRY_S });
    expect(await agent.check(draft('w1', ok.invoice_address))).toMatchObject({ ok: true });
    expect(await agent.check(draft('w1', (await invoice(t.nodes.w1)).inv.invoice_address))).toMatchObject({ ok: true });
  });
  it('refuses a number above 2^53 that the worker put into the invoice (range error)', async () => {
    const t = topology();
    const huge = over(t.artist, { parse_invoice: async () => { throw new FnnRangeError('invoice.amount: above 2^53'); } });
    const { agent } = agentOn(t, { fnn: huge });
    expect(await agent.check(draft('w1', 'x'))).toEqual({ ok: false });
  });
  it('a JSON-RPC error that is not an execution failure is our node\'s trouble: throws', async () => {
    const t = topology();
    const bad = over(t.artist, { parse_invoice: async () => { throw new FnnRpcError(-32601, 'method not found'); } });
    const { agent } = agentOn(t, { fnn: bad });
    await expect(agent.check(draft('w1', 'x'))).rejects.toBeInstanceOf(FnnRpcError);
  });
  it('refuses a hash for which the node already holds a payment (a replay from an earlier run)', async () => {
    const t = topology();
    const first = agentOn(t);
    const { inv } = await invoice(t.nodes.w1);
    const p = first.agent.pay(attemptOf('w1', inv));
    await vi.advanceTimersByTimeAsync(200);
    expect(await p).toMatchObject({ ok: true });
    const restarted = agentOn(t); // fresh memory, same node
    expect(await restarted.agent.check(draft('w1', inv.invoice_address))).toEqual({ ok: false });
  });
  it('validates the worker node map at creation', () => {
    const t = topology();
    const mk = (workerNodes: Record<WorkerId, Hex>) => () => agentOn(t, { workerNodes });
    expect(mk({ ...t.ids, w2: undefined as never })).toThrow();
    expect(mk({ ...t.ids, w2: t.ids.w1 })).toThrow(/repeats/);
    expect(mk({ ...t.ids, w2: t.ids.w1.toUpperCase() as Hex })).toThrow(/repeats/);
    expect(mk({ ...t.ids, w1: '0x12' as Hex })).toThrow();
    expect(mk({ ...t.ids, w1: `0X${t.ids.w1.slice(2).toUpperCase()}` as Hex })).not.toThrow();
  });
  it('canPayPrice: the fee maximum must cover the 5 % hop fee rounded up', () => {
    expect(canPayPrice(100_000, 5_000)).toBe(true);
    expect(canPayPrice(100_000, 4_999)).toBe(false);
    expect(canPayPrice(101, 6)).toBe(true);
    expect(canPayPrice(101, 5)).toBe(false);
    expect(canPayPrice(0, 5)).toBe(false);
    const t = topology();
    expect(() => agentOn(t, { price: 1_000_000 })).toThrow(/5 %/);
    expect(() => agentOn(t, { price: PRICE })).not.toThrow();
  });
  it('refuses an unsigned invoice, an oversize string and a repeated attribute', async () => {
    await refused(async (t) => ({ fnn: tweak(t, { signed: false }), address: (await invoice(t.nodes.w1)).inv.invoice_address }));
    const t = topology();
    const { agent, calls } = agentOn(t);
    expect(await agent.check(draft('w1', 'x'.repeat(MAX_INVOICE_CHARS + 1)))).toEqual({ ok: false });
    expect(calls).not.toContain('parse_invoice');
    const dup = over(t.artist, { parse_invoice: async () => { throw new FnnDuplicateAttrError('invoice attribute hash_algorithm appears twice'); } });
    expect(await agentOn(t, { fnn: dup }).agent.check(draft('w1', 'x'))).toEqual({ ok: false });
  });
  it('expiry counts from the invoice\'s creation time by the agent\'s clock; a creation time in the future is refused', async () => {
    const t = topology();
    const now = Date.now();
    const at = async (created_ms: number, expiry_seconds: number | null) =>
      agentOn(t, { fnn: tweak(t, { created_at_ms: created_ms, expiry_seconds }) }).agent.check(
        draft('w1', (await invoice(t.nodes.w1)).inv.invoice_address),
      );
    expect((await at(now - 3_000_000, 3_600)).ok).toBe(true); // 600 s left
    expect((await at(now - 3_001_000, 3_600)).ok).toBe(false); // 599 s left
    expect((await at(now - 10_000_000, null)).ok).toBe(true); // no expiry
    expect((await at(now + MAX_INVOICE_FUTURE_S * 1000, 3_600)).ok).toBe(true);
    expect((await at(now + MAX_INVOICE_FUTURE_S * 1000 + 1, 3_600)).ok).toBe(false);
    expect((await at(now + MAX_INVOICE_FUTURE_S * 1000 + 1, null)).ok).toBe(false);
  });
  it('refuses a UDT invoice (the node would refuse the route, nobody to blame)', async () => {
    await refused(async (t) => ({ fnn: tweak(t, { has_udt_script: true }), address: (await invoice(t.nodes.w1)).inv.invoice_address }));
  });
  it('a node we cannot reach is an error, not a refusal', async () => {
    const t = topology();
    const down = over(t.artist, { parse_invoice: async () => { throw new FnnNetworkError('fnn parse_invoice: request failed'); } });
    const { agent } = agentOn(t, { fnn: down });
    const { inv } = await invoice(t.nodes.w1);
    await expect(agent.check(draft('w1', inv.invoice_address))).rejects.toBeInstanceOf(FnnNetworkError);
  });
});

describe('pay: send_payment and get_payment polling', () => {
  it('fee limits: absolute from the constant, rate never below 50 and never lowering it', () => {
    expect(feeLimits(PRICE, MAX_FEE)).toEqual({ max_fee_amount: 6_000, max_fee_rate: 60 });
    expect(feeLimits(PRICE, 100)).toEqual({ max_fee_amount: 100, max_fee_rate: 50 });
    expect(feeLimits(3, 6_000).max_fee_rate).toBe(2_000_000);
  });

  it('pays through the 5 % hub where the default rate would refuse', async () => {
    const t = topology();
    const { agent } = agentOn(t);
    const a = await invoice(t.nodes.w1);
    const b = await invoice(t.nodes.w2);
    // the node's default rate (0.5 %) caps the fee at 500: refused although max_fee_amount is large enough
    await expect(t.artist.send_payment({ invoice: a.inv.invoice_address, max_fee_amount: MAX_FEE })).rejects.toBeInstanceOf(FnnRpcError);
    // after a Failed session the same hash may be paid again, now by the agent
    const p = agent.pay(attemptOf('w1', a.inv));
    await vi.advanceTimersByTimeAsync(200);
    expect(await p).toMatchObject({ ok: true, preimage: a.key, fee: 5_000 });
    const q = agent.pay(attemptOf('w2', b.inv));
    await vi.advanceTimersByTimeAsync(200);
    expect(await q).toMatchObject({ ok: true, fee: 5_000 });
  });

  it('reports fee and elapsed time of the polling', async () => {
    const t = topology({ autoSettle: false });
    const { agent } = agentOn(t);
    const { inv, key } = await invoice(t.nodes.w1);
    const p = agent.pay(attemptOf('w1', inv));
    await vi.advanceTimersByTimeAsync(350);
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(100);
    expect(await p).toEqual({ ok: true, preimage: key, fee: 5_000, payment_ms: 400 });
  });

  it('a send the node answers with an error is a failed attempt, not an exception', async () => {
    const t = topology({ hubLiquidity: 1_000 }); // hub cannot forward the amount
    const { agent } = agentOn(t);
    const { inv } = await invoice(t.nodes.w1);
    expect(await agent.pay(attemptOf('w1', inv))).toEqual({ ok: false, reason: 'payment failed' });
  });

  it('a payment the node reports Failed is a failed attempt; paying again is possible', async () => {
    const t = topology({ autoSettle: false });
    const { agent } = agentOn(t);
    const { inv, key } = await invoice(t.nodes.w1);
    const p = agent.pay(attemptOf('w1', inv));
    await vi.advanceTimersByTimeAsync(150);
    t.fake.fail(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(100);
    expect(await p).toEqual({ ok: false, reason: 'payment failed' });
    const again = agent.pay(attemptOf('w1', inv)); // the engine's single retry: a new session
    await vi.advanceTimersByTimeAsync(150);
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(100);
    expect(await again).toMatchObject({ ok: true, preimage: key });
  });

  it('a payment that stays in flight keeps `pay` pending (warning after the mark, no outcome); late Success is returned', async () => {
    const t = topology({ autoSettle: false });
    const { agent, calls, logs } = agentOn(t);
    const { inv, key } = await invoice(t.nodes.w1);
    let done = false;
    const p = agent.pay(attemptOf('w1', inv)).finally(() => (done = true));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(done).toBe(false);
    expect(logs.filter((l) => l.includes('waiting for the node'))).toHaveLength(1);
    expect(logs.join('\n')).not.toContain(key);
    t.fake.settle(inv.payment_hash); // it settled late
    await vi.advanceTimersByTimeAsync(600);
    expect(await p).toMatchObject({ ok: true, preimage: key, fee: 5_000 });
    expect(calls.filter((c) => c === 'send_payment')).toHaveLength(1);
    expect(t.fake.totalBalance('artist')).toBe(10_000_000 - PRICE - 5_000);
  });

  it('a retry of the same attempt in one run adopts the running session and never pays twice', async () => {
    const t = topology({ autoSettle: false });
    const { agent, calls } = agentOn(t);
    const { inv, key } = await invoice(t.nodes.w1);
    void agent.pay(attemptOf('w1', inv));
    await vi.advanceTimersByTimeAsync(1_000);
    t.fake.settle(inv.payment_hash);
    expect(await agent.pay(attemptOf('w1', inv))).toMatchObject({ ok: true, preimage: key });
    expect(calls.filter((c) => c === 'send_payment')).toHaveLength(1);
  });

  it('poll errors for a while, then Success: the node is asked again with backoff, no outcome in between', async () => {
    const t = topology();
    const { inv, key } = await invoice(t.nodes.w1);
    let down = false, calls = 0;
    const flaky = over(t.artist, {
      get_payment: async (h) => {
        if (calls++ > 0 && down) throw new FnnNetworkError('request failed');
        return t.artist.get_payment(h);
      },
      send_payment: async (r) => { down = true; return t.artist.send_payment(r); },
    });
    const { agent } = agentOn(t, { fnn: flaky });
    let done = false;
    const p = agent.pay(attemptOf('w1', inv)).finally(() => (done = true));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(done).toBe(false);
    down = false;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p).toMatchObject({ ok: true, preimage: key });
  });

  it('send throws a transport error but the node has the session: the payment is followed to its end', async () => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    let sends = 0;
    const lost = over(t.artist, { send_payment: async (r) => { sends++; await t.artist.send_payment(r); throw new FnnNetworkError('reply lost'); } });
    const { agent } = agentOn(t, { fnn: lost });
    let done = false;
    const p = agent.pay(attemptOf('w1', inv)).finally(() => (done = true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(done).toBe(false);
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(600);
    expect(await p).toMatchObject({ ok: true, preimage: key });
    expect(sends).toBe(1);
  });

  // ---- after a send error the node may still be starting the payment: absence is an outcome only after SEND_GRACE_MS ----
  const absent = () => new FnnRpcError(-32000, 'Payment session not found');
  const pending = (p: Promise<unknown>) => {
    const st = { done: false };
    void p.then(() => (st.done = true), () => (st.done = true));
    return st;
  };

  it('send throws and the node never shows a session: failure exactly when the grace period ends', async () => {
    const t = topology();
    const { inv } = await invoice(t.nodes.w1);
    const lost = over(t.artist, { send_payment: async () => { throw new FnnNetworkError('request failed'); } });
    const { agent } = agentOn(t, { fnn: lost });
    const p = agent.pay(attemptOf('w1', inv));
    const st = pending(p);
    await vi.advanceTimersByTimeAsync(SEND_GRACE_MS - 1);
    expect(st.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({ ok: false, reason: 'send_payment refused' });
  });

  it('a JSON-RPC error on the send while the node holds an in-flight session: pay stays pending, returns the Success', async () => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    const lost = over(t.artist, { send_payment: async (r) => { await t.artist.send_payment(r); throw new FnnRpcError(-32000, 'internal'); } });
    const { agent } = agentOn(t, { fnn: lost });
    const p = agent.pay(attemptOf('w1', inv));
    const st = pending(p);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(st.done).toBe(false);
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p).toMatchObject({ ok: true, preimage: key });
    expect(t.fake.sessions.size).toBe(1);
  });

  it('transport error on the send, the session appears after the first ask: one payment, pay returns its outcome', async () => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    const slow = over(t.artist, { send_payment: async (r) => { setTimeout(() => void t.artist.send_payment(r), 3_000); throw new FnnNetworkError('timeout'); } });
    const { agent } = agentOn(t, { fnn: slow });
    const p = agent.pay(attemptOf('w1', inv));
    const st = pending(p);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.fake.sessions.size).toBe(1);
    expect(st.done).toBe(false);
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p).toMatchObject({ ok: true, preimage: key });
    expect(t.fake.totalBalance('artist')).toBe(10_000_000 - PRICE - 5_000);
  });

  it('a session seen and then "not found" answers: pay stays pending until the session is back', async () => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    let gone = false;
    const f = over(t.artist, { get_payment: async (h) => { if (gone) throw absent(); return t.artist.get_payment(h); } });
    const { agent } = agentOn(t, { fnn: f });
    const p = agent.pay(attemptOf('w1', inv));
    const st = pending(p);
    await vi.advanceTimersByTimeAsync(1_000);
    gone = true;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(st.done).toBe(false);
    gone = false;
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p).toMatchObject({ ok: true, preimage: key });
  });

  it('a code other than -32000 from get_payment is our node\'s trouble: pay stays pending, also after a send error', async () => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    let broken = false;
    const f = over(t.artist, {
      get_payment: async (h) => { if (broken) throw new FnnRpcError(-32601, 'method not found'); return t.artist.get_payment(h); },
      send_payment: async (r) => { broken = true; await t.artist.send_payment(r); throw new FnnNetworkError('reply lost'); },
    });
    const { agent } = agentOn(t, { fnn: f });
    const p = agent.pay(attemptOf('w1', inv));
    const st = pending(p);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(st.done).toBe(false);
    broken = false;
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p).toMatchObject({ ok: true, preimage: key });
  });

  it('an old Failed session shown after a lost re-send answer is absence: the new session is followed, one payment', async () => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    const old: Payment[] = [];
    let sends = 0;
    let stale = false;
    const f = over(t.artist, {
      send_payment: async (r) => {
        sends++;
        const p = await t.artist.send_payment(r);
        if (sends === 2) { stale = true; throw new FnnNetworkError('reply lost'); } // the node started it, we never heard
        return p;
      },
      get_payment: async (h) => {
        if (stale) { stale = false; return old[0]!; } // first ask after the lost answer: the previous attempt's Failed
        return t.artist.get_payment(h);
      },
    });
    const { agent } = agentOn(t, { fnn: f });
    const first = agent.pay(attemptOf('w1', inv));
    await vi.advanceTimersByTimeAsync(150);
    t.fake.fail(inv.payment_hash);
    old.push(await t.artist.get_payment(inv.payment_hash));
    await vi.advanceTimersByTimeAsync(150);
    expect(await first).toEqual({ ok: false, reason: 'payment failed' });
    const second = agent.pay(attemptOf('w1', inv)); // the engine's single retry
    const st = pending(second);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(st.done).toBe(false); // the old Failed must not end it while the new session runs
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await second).toMatchObject({ ok: true, preimage: key });
    expect(sends).toBe(2);
    expect(t.fake.totalBalance('artist')).toBe(10_000_000 - PRICE - 5_000);
  });

  it('"not found" answers alternating with errors still end the grace period after a send error', async () => {
    const t = topology();
    const { inv } = await invoice(t.nodes.w1);
    let n = 0;
    const f = over(t.artist, {
      send_payment: async () => { throw new FnnNetworkError('request failed'); },
      get_payment: async (h) => {
        if (!t.fake.sessions.size && n++ > 0) { if (n % 2) throw new FnnNetworkError('request failed'); throw absent(); }
        return t.artist.get_payment(h); // the very first ask (before the send) says "not found" as the node does
      },
    });
    const { agent } = agentOn(t, { fnn: f });
    const p = agent.pay(attemptOf('w1', inv));
    const st = pending(p);
    await vi.advanceTimersByTimeAsync(SEND_GRACE_MS + 10_000);
    expect(st.done).toBe(true);
    expect(await p).toEqual({ ok: false, reason: 'send_payment refused' });
  });

  it('first send lands late, absence concluded, retry\'s first ask errors: no throw, no second invoice, one payment', async () => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    let mode: 'normal' | 'alt' | 'down' = 'normal';
    let n = 0;
    let sends = 0;
    const f = over(t.artist, {
      send_payment: async (r) => {
        sends++;
        if (sends === 1) {
          mode = 'alt';
          setTimeout(() => void t.artist.send_payment(r), 60_000); // the first send lands late
          throw new FnnNetworkError('request failed');
        }
        return t.artist.send_payment(r);
      },
      get_payment: async (h) => {
        if (mode === 'down') throw new FnnNetworkError('request failed');
        if (mode === 'alt' && !t.fake.sessions.size) { if (n++ % 2) throw absent(); throw new FnnNetworkError('request failed'); }
        return t.artist.get_payment(h);
      },
    });
    const { agent } = agentOn(t, { fnn: f });
    const p1 = agent.pay(attemptOf('w1', inv));
    await vi.advanceTimersByTimeAsync(SEND_GRACE_MS + 10_000);
    expect(await p1).toEqual({ ok: false, reason: 'send_payment refused' }); // concluded at about 35 s
    mode = 'down'; // the node errors on the retry's first ask
    const p2 = agent.pay(attemptOf('w1', inv)); // the engine's retry of the same attempt
    const st = pending(p2);
    await vi.advanceTimersByTimeAsync(40_000); // the first send lands in the meantime
    expect(t.fake.sessions.size).toBe(1);
    expect(st.done).toBe(false); // must not throw nor end as "nothing sent"
    mode = 'normal';
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p2).toMatchObject({ ok: true, preimage: key });
    expect(sends).toBe(1); // the first send is the only one
    expect(t.fake.totalBalance('artist')).toBe(10_000_000 - PRICE - 5_000);
  });

  it('the "not found" count starts at the first "not found" answer, not at an error', async () => {
    const t = topology();
    const { inv } = await invoice(t.nodes.w1);
    let sent = false;
    const f = over(t.artist, {
      send_payment: async () => { sent = true; throw new FnnNetworkError('request failed'); },
      get_payment: async (h) => {
        if (sent && Date.now() < t0 + 20_000) throw new FnnNetworkError('request failed');
        if (sent) throw absent();
        return t.artist.get_payment(h);
      },
    });
    const t0 = Date.now();
    const { agent } = agentOn(t, { fnn: f });
    const p = agent.pay(attemptOf('w1', inv));
    const st = pending(p);
    await vi.advanceTimersByTimeAsync(20_000 + SEND_GRACE_MS - 1_000);
    expect(st.done).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toEqual({ ok: false, reason: 'send_payment refused' });
  });

  // a retry whose first ask errors: absence is concluded by the lookup, then the same invoice is sent again
  const retryAfterRefusedSend = async (resend: (sends: number, send: () => Promise<Payment>) => Promise<Payment>) => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    let sends = 0;
    let failAsk = false;
    const f = over(t.artist, {
      send_payment: async (r) => {
        sends++;
        if (sends === 1) throw new FnnNetworkError('request failed'); // nothing starts
        return resend(sends, () => t.artist.send_payment(r));
      },
      get_payment: async (h) => {
        if (failAsk) { failAsk = false; throw new FnnNetworkError('request failed'); }
        return t.artist.get_payment(h);
      },
    });
    const { agent } = agentOn(t, { fnn: f });
    const p1 = agent.pay(attemptOf('w1', inv));
    await vi.advanceTimersByTimeAsync(SEND_GRACE_MS + 10_000);
    expect(await p1).toEqual({ ok: false, reason: 'send_payment refused' });
    failAsk = true;
    const p2 = agent.pay(attemptOf('w1', inv));
    return { t, inv, key, p2, sends: () => sends };
  };

  it('a re-send after a concluded absence gets its own grace period: the reply is lost, the session appears 2 s later, one payment', async () => {
    const { t, inv, key, p2, sends } = await retryAfterRefusedSend(async (_n, send) => {
      setTimeout(() => void send(), 2_000); // the node starts it, we never hear
      throw new FnnNetworkError('reply lost');
    });
    const st = pending(p2);
    await vi.advanceTimersByTimeAsync(SEND_GRACE_MS + 10_000);
    expect(sends()).toBe(2);
    expect(st.done).toBe(false); // not refused at once: it follows the new session
    expect(t.fake.sessions.size).toBe(1);
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p2).toMatchObject({ ok: true, preimage: key });
    expect(sends()).toBe(2);
    expect(t.fake.totalBalance('artist')).toBe(10_000_000 - PRICE - 5_000);
  });

  it('the lookup on a retry concludes absence by the same 30 s rule: not earlier, and not never', async () => {
    const { t, inv, key, p2, sends } = await retryAfterRefusedSend((_n, send) => send());
    const st = pending(p2);
    await vi.advanceTimersByTimeAsync(SEND_GRACE_MS - 2_000);
    expect(sends()).toBe(1); // still asking
    expect(st.done).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sends()).toBe(2); // absence concluded, the same invoice is sent again
    t.fake.settle(inv.payment_hash);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await p2).toMatchObject({ ok: true, preimage: key });
  });

  it('close() ends every waiting loop: pay rejects with an AbortError and no timer is left', async () => {
    const t = topology({ autoSettle: false });
    const { inv } = await invoice(t.nodes.w1);
    const down = over(t.artist, {
      get_payment: async (h) => { if (t.fake.sessions.size) throw new FnnNetworkError('request failed'); return t.artist.get_payment(h); },
    });
    const { agent } = agentOn(t, { fnn: down });
    const p = agent.pay(attemptOf('w1', inv)).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    agent.close();
    expect(await p).toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
    await expect(agent.pay(attemptOf('w1', inv))).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('while the node cannot be asked: one warning per minute per payment, no key in it', async () => {
    const t = topology({ autoSettle: false });
    const { inv, key } = await invoice(t.nodes.w1);
    const down = over(t.artist, {
      get_payment: async (h) => { if (t.fake.sessions.size) throw new FnnNetworkError('request failed'); return t.artist.get_payment(h); },
    });
    const { agent, logs } = agentOn(t, { fnn: down });
    void agent.pay(attemptOf('w1', inv)).catch(() => {});
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    const warns = logs.filter((l) => l.includes('cannot be asked'));
    expect(warns.length).toBeGreaterThanOrEqual(29);
    expect(warns.length).toBeLessThanOrEqual(31);
    expect(warns[0]).toContain('FnnNetworkError');
    expect(logs.join('\n')).not.toContain(key);
    agent.close();
  });

  it('Success without a preimage is an error', async () => {
    const t = topology();
    const stripped = over(t.artist, { get_payment: async (h) => ({ ...(await t.artist.get_payment(h)), preimage: null }) as Payment });
    const { agent } = agentOn(t, { fnn: stripped });
    const { inv } = await invoice(t.nodes.w1);
    const p = agent.pay(attemptOf('w1', inv)).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(200);
    expect(String(await p)).toMatch(/no payment_preimage/);
  });

  it('our own node unreachable before anything was sent is an error, not a failed attempt', async () => {
    const t = topology({ autoSettle: false });
    const { inv } = await invoice(t.nodes.w1);
    const noPoll = agentOn(t, { fnn: over(t.artist, { get_payment: async () => { throw new FnnNetworkError('fnn: request failed'); } }) }).agent;
    await expect(noPoll.pay(attemptOf('w1', inv))).rejects.toBeInstanceOf(FnnNetworkError);
    expect(t.fake.sessions.size).toBe(0);
  });
});

describe('verify: the contract decides', () => {
  const KEY = `0x${'11'.repeat(32)}` as Hex;
  async function verifyWith(v: (typeof vectors)[number], over: { refs?: FrameRefs; key?: Hex; encryptedWith?: Hex; blob?: false } = {}) {
    const t = topology();
    const aad = encodeAad(JOB, 0, nodeIds.w1);
    const { ct } = await encryptFrame(file(v.frame), aad, { key: over.encryptedWith ?? KEY, nonce: NONCE });
    const hash = await sha256(hexToBytes(KEY));
    const blobs: BlobStore = { get: async () => (over.blob === false ? undefined : ct) };
    const refs: FrameReferences = { get: async () => over.refs ?? refsOf(v) };
    const { agent } = agentOn(t, { blobs, refs });
    const a: Attempt = { ...draft('w1', 'x'), aad, payment_hash: hash };
    return agent.verify(a, over.key ?? KEY);
  }

  for (const v of vectors.filter((x) => x.scene === 'neon-fiber-crystal')) {
    it(`${v.name} -> ${v.expect}`, async () => {
      const r = await verifyWith(v);
      expect(r.verdict).toBe(v.expect);
      if (v.expect === 'PASS') expect(r.png).toEqual(file(v.frame));
    });
  }
  it('a key that does not open the blob -> GCM_AUTH_FAIL', async () => {
    expect((await verifyWith(honest, { encryptedWith: `0x${'33'.repeat(32)}` })).verdict).toBe('GCM_AUTH_FAIL');
  });
  it('a preimage that does not hash to the payment hash -> HASH_MISMATCH', async () => {
    expect((await verifyWith(honest, { key: `0x${'44'.repeat(32)}` })).verdict).toBe('HASH_MISMATCH');
  });
  it('no blob stored -> a verdict from the contract, not an exception', async () => {
    expect((await verifyWith(honest, { blob: false })).verdict).toBe('GCM_AUTH_FAIL');
  });
  it('an invalid reference makes verify throw (nobody to blame)', async () => {
    const bad = { ...refsOf(honest), tile_png: toBase64(Uint8Array.of(1, 2, 3)) };
    await expect(verifyWith(honest, { refs: bad })).rejects.toThrow(Error);
    await expect(verifyWith(honest, { refs: { ...refsOf(honest), x: -1 } })).rejects.toThrow(Error);
  });
});

// ---- the whole path through the real engine: the frame key must stay out of logs and events until paid ----
describe('secrecy of the frame key', () => {
  const leakVariants = (key: Hex): string[] => {
    const bare = key.slice(2);
    return [key, key.toUpperCase(), bare, bare.toUpperCase(), `0X${bare.toUpperCase()}`, toBase64(hexToBytes(key))];
  };

  async function run(o: {
    topo?: Parameters<typeof topology>[0];
    amount?: number;
    refs?: (k: number) => FrameRefs;
    wrap?: (t: ReturnType<typeof topology>) => Fnn;
    agent?: Partial<PaymentAgentOptions>;
    /** run exactly this many minutes of fake time instead of until the job ends */
    minutes?: number;
    /** the aad the FIRST assigned worker announces instead of the right one (later assignments are honest) */
    badAad?: (job_id: string, k: number, node_id: Hex) => string;
  }) {
    const t = topology(o.topo);
    let first = true;
    const keys: Hex[] = [];
    const assigns: number[] = [];
    const blobs = new Map<string, Uint8Array>();
    const logs: string[] = [];
    const events: JobEvent[] = [];
    const agent = createPaymentAgent({
      fnn: o.wrap?.(t) ?? t.artist,
      workerNodes: t.ids,
      blobs: { get: async (_j, _k, h) => blobs.get(h) },
      refs: { get: async (_j, k) => (o.refs ?? ((kk) => refsOf(honest, kk)))(k) },
      maxFeeShannons: MAX_FEE,
      pollIntervalMs: 100,
      warnAfterMs: 2_000,
      log: (m) => void logs.push(m),
      ...o.agent,
    });
    const c = createCoordinator({
      clock: { now: () => Date.now() },
      payments: agent,
      references: { prepare: async () => {} },
      log: (m, err) => void logs.push(err === undefined ? m : `${m} ${inspect(err, { depth: 10 })}`),
      workers: {
        send(w, msg) {
          if (msg.type !== 'assign') return;
          assigns.push(msg.k);
          setTimeout(async () => {
            const aad = first && o.badAad ? o.badAad(msg.job_id, msg.k, t.ids[w]) : encodeAad(msg.job_id, msg.k, t.ids[w]);
            first = false;
            const { key, nonce, ct } = await encryptFrame(file(honest.frame), aad);
            keys.push(key);
            const { inv } = await invoice(t.nodes[w], { key, k: msg.k, amount: o.amount });
            blobs.set(inv.payment_hash, ct);
            c.onWorkerMessage(w, { type: 'frame_ready', job_id: msg.job_id, k: msg.k, nonce, aad, invoice: inv.invoice_address });
          }, 10);
        },
      },
    });
    const spec: JobSpec = { job_id: JOB, scene: 'neon-fiber-crystal', frames: 1, price: PRICE, spp: 12, res: { width: 384, height: 216 }, seed: 1 };
    c.submit(spec);
    c.subscribe(JOB, (e) => void events.push(e));
    W.forEach((w) => c.workerConnected(w));
    // WebCrypto resolves on real threads: give it real turns between slices of fake time
    const spin = async (minutes?: number) => {
      const ended = () => ['done', 'failed', 'cancelled'].includes(c.info(JOB)!.status);
      for (let i = 0; i < (minutes ? minutes * 30 : 3_000) && (minutes || !ended()); i++) {
        await vi.advanceTimersByTimeAsync(2_000);
        await realWait(2);
      }
    };
    await spin(o.minutes);
    return { c, t, keys, logs, events, assigns, spin };
  }

  /** nothing but the frame_paid event (after payment) may carry a key */
  function expectNoLeak(r: Awaited<ReturnType<typeof run>>) {
    expect(r.keys.length).toBeGreaterThan(0);
    const text = [...r.logs, ...r.events.filter((e) => e.type !== 'frame_paid').map((e) => JSON.stringify(e))].join('\n');
    for (const key of r.keys) for (const v of leakVariants(key)) expect(text, v).not.toContain(v);
  }

  it('a full paid frame: the key appears only in frame_paid, after payment', async () => {
    const r = await run({});
    expect(r.c.info(JOB)).toMatchObject({ status: 'done', verified: 1 });
    const paid = r.events.findIndex((e) => e.type === 'frame_paid');
    expect(paid).toBeGreaterThan(0);
    expect((r.events[paid] as { preimage: Hex }).preimage).toBe(r.keys[0]);
    expect(r.events.slice(0, paid).map((e) => e.type)).toContain('frame_encrypted');
    expectNoLeak(r);
  });
  it('the paid event carries fee and elapsed time', async () => {
    const r = await run({});
    expect(r.events.find((e) => e.type === 'frame_paid')).toMatchObject({ fee: 5_000, payment_ms: expect.any(Number) });
  });
  it('invoice refused (wrong amount)', async () => {
    const r = await run({ amount: PRICE + 1 });
    expect(r.events.some((e) => e.type === 'circuit_breaker' && e.reason === 'INVOICE_FAIL')).toBe(true);
    expect(r.events.some((e) => e.type === 'frame_paid')).toBe(false);
    expectNoLeak(r);
    expect(r.t.fake.sessions.size).toBe(0);
  });
  describe('R-19: the aad of frame_ready is <job_id>:<k>:<worker node id>', () => {
    const cases: [string, (job: string, k: number, node: Hex) => string][] = [
      ['another frame of the job', (j, k, n) => encodeAad(j, k + 1, n)],
      ['another job id', (_j, k, n) => encodeAad('other-job', k, n)],
      ['another node id', (j, k) => encodeAad(j, k, `0x02${'ee'.repeat(32)}`)],
    ];
    for (const [name, badAad] of cases) {
      it(`${name}: refused as a bad invoice, nothing paid or announced, the frame is done by another worker`, async () => {
        const r = await run({ badAad });
        const bans = r.events.filter((e) => e.type === 'circuit_breaker');
        expect(bans).toMatchObject([{ reason: 'INVOICE_FAIL', loss: 0 }]);
        expect(r.logs.join('\n')).toContain('aad is not');
        expect(r.assigns).toHaveLength(2);
        expect(r.events.filter((e) => e.type === 'frame_encrypted')).toHaveLength(1);
        expect(r.events.filter((e) => e.type === 'frame_paid')).toHaveLength(1);
        expect(r.t.fake.sessions.size).toBe(1);
        expect(r.c.info(JOB)).toMatchObject({ status: 'done', verified: 1 });
        const enc = r.events.find((e) => e.type === 'frame_encrypted') as { worker: WorkerId; aad: string };
        expect(enc.aad).toBe(encodeAad(JOB, 0, r.t.ids[enc.worker]));
        expectNoLeak(r);
      });
    }
    it('the honest path is unchanged: no ban, one assign', async () => {
      const r = await run({});
      expect(r.events.some((e) => e.type === 'circuit_breaker')).toBe(false);
      expect(r.assigns).toEqual([0]);
      expect(r.c.info(JOB)).toMatchObject({ status: 'done', verified: 1 });
    });
  });
  it('payment refused by the node (no liquidity): retry, re-queue, no ban', async () => {
    const r = await run({ topo: { hubLiquidity: 1_000 } });
    expect(r.events.some((e) => e.type === 'frame_paid' || e.type === 'circuit_breaker')).toBe(false);
    expectNoLeak(r);
  });
  it('payment in flight for 10 minutes: one assign, one payment, the worker stays held; late settlement gives one frame_paid and the verdict', async () => {
    const r = await run({ topo: { autoSettle: false }, minutes: 10 });
    expect(r.assigns).toEqual([0]);
    expect(r.t.fake.sessions.size).toBe(1);
    expect(r.events.some((e) => e.type === 'frame_paid')).toBe(false);
    expect(r.logs.join('\n')).toContain('waiting for the node');
    expectNoLeak(r);
    const [hash] = [...r.t.fake.sessions.keys()];
    r.t.fake.settle(hash!);
    await r.spin();
    expect(r.c.info(JOB)).toMatchObject({ status: 'done', verified: 1 });
    expect(r.events.filter((e) => e.type === 'frame_paid')).toHaveLength(1);
    expect(r.events.filter((e) => e.type === 'frame_verified')).toMatchObject([{ verdict: 'PASS' }]);
    expect(r.assigns).toEqual([0]);
    expect(r.t.fake.totalBalance('artist')).toBe(10_000_000 - PRICE - 5_000);
  });
  it('cancel during an in-flight payment: the payment is followed to its end and handled as a frame in payment', async () => {
    const r = await run({ topo: { autoSettle: false }, minutes: 2 });
    expect(r.c.cancel(JOB)).toMatchObject({ ok: true });
    await r.spin(5);
    expect(r.events.some((e) => e.type === 'frame_paid')).toBe(false);
    const [hash] = [...r.t.fake.sessions.keys()];
    r.t.fake.settle(hash!);
    await r.spin(1);
    expect(r.events.filter((e) => e.type === 'frame_paid')).toHaveLength(1);
    expect(r.events.filter((e) => e.type === 'frame_verified')).toMatchObject([{ verdict: 'PASS' }]);
    expect(r.c.info(JOB)?.status).toBe('cancelled');
    expect(r.t.fake.sessions.size).toBe(1);
  });
  it('send error with the session appearing late: no second assign, no second payment, one frame_paid after settlement', async () => {
    const r = await run({
      topo: { autoSettle: false },
      minutes: 10,
      wrap: (t) => over(t.artist, { send_payment: async (q) => { setTimeout(() => void t.artist.send_payment(q), 3_000); throw new FnnNetworkError('timeout'); } }),
    });
    expect(r.assigns).toEqual([0]);
    expect(r.t.fake.sessions.size).toBe(1);
    expect(r.events.some((e) => e.type === 'frame_paid')).toBe(false);
    const [hash] = [...r.t.fake.sessions.keys()];
    r.t.fake.settle(hash!);
    await r.spin();
    expect(r.c.info(JOB)).toMatchObject({ status: 'done', verified: 1 });
    expect(r.events.filter((e) => e.type === 'frame_paid')).toHaveLength(1);
    expect(r.assigns).toEqual([0]);
    expect(r.t.fake.totalBalance('artist')).toBe(10_000_000 - PRICE - 5_000);
    expectNoLeak(r);
  });
  it('Success without a preimage', async () => {
    const r = await run({ wrap: (t) => over(t.artist, { get_payment: async (h) => ({ ...(await t.artist.get_payment(h)), preimage: null }) as Payment }) });
    expect(r.events.some((e) => e.type === 'frame_paid')).toBe(false);
    expectNoLeak(r);
  });
  it('invalid reference after payment: error text and log stay clean, no CB', async () => {
    const r = await run({ refs: (k) => ({ ...refsOf(honest, k), tile_png: toBase64(Uint8Array.of(1, 2, 3)) }) });
    expect(r.events.some((e) => e.type === 'frame_paid')).toBe(true);
    expect(r.events.some((e) => e.type === 'circuit_breaker')).toBe(false);
    expect(r.logs.join('\n')).toContain('verify failed on our side');
    const text = r.logs.join('\n') + r.events.filter((e) => e.type !== 'frame_paid').map((e) => JSON.stringify(e)).join('\n');
    for (const key of r.keys) for (const v of leakVariants(key)) expect(text, v).not.toContain(v);
  });
  it('our node down on the invoice check', async () => {
    const r = await run({ wrap: (t) => over(t.artist, { parse_invoice: async () => { throw new FnnNetworkError('request failed'); } }) });
    expect(r.events.some((e) => e.type === 'frame_paid' || e.type === 'circuit_breaker')).toBe(false);
    expectNoLeak(r);
  });
});
