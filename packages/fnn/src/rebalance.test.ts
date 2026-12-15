import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { NodeRole } from '@framemesh/protocol';
import { describe, expect, it, vi } from 'vitest';
import { FnnNetworkError, FnnRpcError, RebalanceError, parseRebalanceEnv, rebalance } from './index.ts';
import type { Fnn, RebalanceConfig } from './index.ts';
import { FakeFnn, serveFnn } from './fixtures.ts';

const CKB = 100_000_000;
const WORKERS = ['w1', 'w2', 'w3'] as const;
const ROLES: NodeRole[] = ['artist', 'hub', ...WORKERS];
const hopFee = (amount: number, ppm: number) => Math.ceil((amount * ppm) / 1_000_000); // exact below 2^53 / ppm

/** Artist - Hub - W1..W3; the Hub takes `ppm` (5 %) for forwarding. Balances in CKB. Time is a fake clock. */
function stand(o: { artist?: [number, number]; workers?: number[]; autoSettle?: boolean; ppm?: number } = {}) {
  const clock = { t: 0 };
  const ppm = o.ppm ?? 50_000;
  const fake = new FakeFnn({ autoSettle: o.autoSettle ?? true, now: () => clock.t });
  const nodes = Object.fromEntries(ROLES.map((r) => [r, fake.addNode(r, { fee_ppm: r === 'hub' ? ppm : 0 })])) as Record<NodeRole, Fnn>;
  const [a, b] = o.artist ?? [100, 900];
  const artistChannel = fake.addChannel('artist', 'hub', { a: a * CKB, b: b * CKB });
  const workerChannel = WORKERS.map((w, i) => fake.addChannel('hub', w, { a: 0, b: (o.workers ?? [300, 300, 300])[i]! * CKB }));
  const cfg: RebalanceConfig = {
    nodes, minBalance: 500 * CKB, hubFeePpm: ppm, now: () => clock.t, sleep: async (ms) => { clock.t += ms; },
  };
  const sends = WORKERS.map((w) => vi.spyOn(nodes[w], 'send_payment'));
  return { fake, nodes, cfg, clock, artistChannel, workerChannel, sends };
}
const sent = (s: ReturnType<typeof stand>) => s.sends.reduce((n, x) => n + x.mock.calls.length, 0);

describe('rebalance', () => {
  it('does nothing above the threshold', async () => {
    const s = stand({ artist: [600, 400] });
    const invoices = vi.spyOn(s.nodes.artist, 'new_invoice');
    const r = await rebalance(s.cfg);
    expect(r).toEqual({ needed: false, artist_before: 600 * CKB, artist_after: 600 * CKB, workers: [] });
    expect(sent(s)).toBe(0);
    expect(invoices).not.toHaveBeenCalled();
  });

  it('pays back through the Hub: Artist rises, the Hub fee fits the limits, a worker keeps its reserve, the report has no ids', async () => {
    const s = stand();
    const r = await rebalance({ ...s.cfg, keep: 50 * CKB });
    const each = Math.floor((250 * CKB * 1_000_000) / 1_050_000);
    expect(r.needed).toBe(true);
    expect(r.workers.map((w) => [w.role, w.outcome, w.amount, w.fee])).toEqual(WORKERS.map((w) => [w, 'paid', each, 250 * CKB - each]));
    expect(r.artist_before).toBe(100 * CKB);
    expect(r.artist_after).toBe(100 * CKB + 3 * each);
    WORKERS.forEach((w, i) => expect(s.fake.balance(w, s.workerChannel[i]!)).toBe(50 * CKB));
    const req = s.sends[0]!.mock.calls[0]![0];
    expect(req.max_fee_amount).toBe(hopFee(each, 50_000));
    expect(req.max_fee_rate).toBeGreaterThanOrEqual(50);
    expect(Math.ceil((each * req.max_fee_rate!) / 1000)).toBeGreaterThanOrEqual(req.max_fee_amount); // the rate never binds
    expect(JSON.stringify(r)).not.toMatch(/0x[0-9a-f]{8}/i);
  });

  it('amount + fee never exceeds what the worker may spend, also where floating point would round up (1000 ppm, 8851 CKB)', async () => {
    const spendable = 885_126_683_441; // (spendable × 10⁶) / 1_001_000 in doubles floors one too high
    const s = stand({ ppm: 1000, artist: [100, 20_000], workers: [0, 0, 0] });
    s.fake.channels.find((c) => c.id === s.workerChannel[0])!.b.balance = spendable;
    const r = await rebalance(s.cfg);
    const w1 = r.workers[0]!;
    expect(w1.outcome).toBe('paid');
    expect(w1.amount + w1.fee).toBeLessThanOrEqual(spendable);
    expect(w1.amount + 1 + hopFee(w1.amount + 1, 1000)).toBeGreaterThan(spendable); // and it is the largest such amount
    expect(s.fake.balance('w1', s.workerChannel[0]!)).toBe(spendable - w1.amount - w1.fee);
  });

  it('never asks the Hub to forward more than its side of the Artist channel; a capped worker allows only the Hub fee', async () => {
    const s = stand({ artist: [100, 300] });
    const r = await rebalance(s.cfg);
    const first = Math.floor((300 * CKB * 1_000_000) / 1_050_000);
    expect(r.workers.map((w) => [w.role, w.outcome, w.amount])).toEqual([
      ['w1', 'paid', first], ['w2', 'paid', 300 * CKB - first], ['w3', 'skipped', 0],
    ]);
    expect(r.workers[2]!.reason).toMatch(/hub cannot forward/);
    expect(s.sends[1]!.mock.calls[0]![0].max_fee_amount).toBe(hopFee(300 * CKB - first, 50_000));
    expect(r.artist_after).toBe(400 * CKB);
  });

  it('skips a worker below the minimum amount', async () => {
    const s = stand({ workers: [300, 1, 300] });
    const r = await rebalance(s.cfg);
    expect(r.workers.map((w) => w.outcome)).toEqual(['paid', 'skipped', 'paid']);
    expect(r.workers[1]!.reason).toMatch(/minimum/);
  });

  it('a worker with no ready channel or two ready channels to the Hub is skipped; an Artist with two is refused', async () => {
    const s = stand();
    s.fake.addChannel('hub', 'w2', { a: 0, b: 300 * CKB });
    s.fake.channels.find((c) => c.id === s.workerChannel[2])!.state = 'Closed';
    const r = await rebalance(s.cfg);
    expect(r.workers.map((w) => [w.role, w.outcome, w.reason])).toEqual([
      ['w1', 'paid', undefined], ['w2', 'skipped', '2 ready channels to the hub, one expected'], ['w3', 'skipped', '0 ready channels to the hub, one expected'],
    ]);
    s.fake.addChannel('artist', 'hub', { a: CKB, b: CKB });
    await expect(rebalance(s.cfg)).rejects.toThrow(/artist has 2 ready channels/);
  });

  it('a failed payment of one worker does not stop the others; polls until the payment ends', async () => {
    const s = stand({ autoSettle: false });
    let polls = 0;
    const sleep = async () => {
      polls++;
      for (const [hash, x] of s.fake.sessions) {
        if (x.payment.status !== 'Inflight') continue;
        if (x.payer === 'w1') s.fake.fail(hash); else s.fake.settle(hash);
      }
    };
    const r = await rebalance({ ...s.cfg, sleep });
    expect(r.workers.map((w) => [w.role, w.outcome])).toEqual([['w1', 'failed'], ['w2', 'paid'], ['w3', 'paid']]);
    expect(r.workers[0]!.reason).toBe('payment failed');
    expect(polls).toBe(3);
    expect(r.artist_after).toBe(100 * CKB + r.workers[1]!.amount + r.workers[2]!.amount);
  });

  it('dry run reports the plan and pays nothing', async () => {
    const s = stand();
    const invoices = vi.spyOn(s.nodes.artist, 'new_invoice');
    const r = await rebalance({ ...s.cfg, dryRun: true });
    expect(r.workers.map((w) => [w.outcome, w.reason, w.amount > 0])).toEqual(WORKERS.map(() => ['skipped', 'dry run', true]));
    expect(sent(s)).toBe(0);
    expect(invoices).not.toHaveBeenCalled();
    expect(r.artist_after).toBe(100 * CKB);
  });

  it('force pays even above the threshold', async () => {
    const s = stand({ artist: [600, 400] });
    const r = await rebalance({ ...s.cfg, force: true });
    expect(r.needed).toBe(true);
    expect(r.workers[0]!.outcome).toBe('paid');
  });

  it('a payment still running at the time limit is not paid, keeps its share of the cap, and artist_after is what the node says', async () => {
    const s = stand({ autoSettle: false, artist: [100, 300], workers: [300, 300, 0] });
    const first = Math.floor((300 * CKB * 1_000_000) / 1_050_000);
    const sleep = async (ms: number) => {
      s.clock.t += ms;
      if (s.clock.t <= 5000) return;
      for (const [hash, x] of s.fake.sessions) if (x.payer === 'w1' && x.payment.status === 'Inflight') s.fake.settle(hash); // lands late
    };
    const r = await rebalance({ ...s.cfg, timeout_ms: 5000, poll_ms: 1000, sleep });
    const late = 'timeout: the payment may still complete';
    expect(r.workers.map((w) => [w.role, w.outcome, w.amount, w.reason])).toEqual([
      ['w1', 'failed', first, late], ['w2', 'failed', 300 * CKB - first, late], ['w3', 'skipped', 0, 'below the minimum amount'],
    ]);
    expect(s.clock.t).toBe(10_000);
    expect(r.artist_after).toBe(100 * CKB + first);
  });

  it('takes the outcome from get_payment when send_payment throws after the node accepted the payment', async () => {
    const s = stand();
    const real = Object.getPrototypeOf(s.nodes.w1).send_payment.bind(s.nodes.w1) as Fnn['send_payment']; // the spy wraps the instance method
    s.sends[0]!.mockImplementation(async (req) => { await real(req); throw new Error('reply lost'); });
    const r = await rebalance(s.cfg);
    expect(r.workers[0]).toMatchObject({ role: 'w1', outcome: 'paid' });
    expect(r.artist_after).toBe(100 * CKB + r.workers.reduce((n, w) => n + (w.outcome === 'paid' ? w.amount : 0), 0));
  });

  it('a get_payment error is not an outcome: it asks again', async () => {
    const s = stand();
    vi.spyOn(s.nodes.w1, 'get_payment').mockRejectedValueOnce(new FnnNetworkError('down'));
    const r = await rebalance(s.cfg);
    expect(r.workers.map((w) => w.outcome)).toEqual(['paid', 'paid', 'paid']);
  });

  it('"no session" counts only after the time limit; a send that never started fails that worker only', async () => {
    const s = stand();
    s.sends[0]!.mockRejectedValue(new Error('down'));
    const r = await rebalance({ ...s.cfg, timeout_ms: 30_000 });
    expect(r.workers.map((w) => w.outcome)).toEqual(['failed', 'paid', 'paid']);
    expect(r.workers[0]!.reason).toBe('the node never started the payment');
    expect(s.clock.t).toBe(30_000);
  });

  it('a node error before the payment fails that worker by error name only', async () => {
    const s = stand();
    vi.spyOn(s.nodes.w2, 'list_channels').mockRejectedValue(new FnnNetworkError(`secret ${'0x'.padEnd(66, 'ab')}`));
    const r = await rebalance(s.cfg);
    expect(r.workers.map((w) => [w.outcome, w.reason])).toEqual([['paid', undefined], ['failed', 'error: FnnNetworkError'], ['paid', undefined]]);
  });

  it('rejects an Artist without a ready channel to the Hub', async () => {
    const s = stand();
    s.fake.channels[0]!.state = 'Closed';
    await expect(rebalance(s.cfg)).rejects.toBeInstanceOf(RebalanceError);
  });
});

describe('parseRebalanceEnv', () => {
  const urls = Object.fromEntries(ROLES.map((r) => [`FNN_${r.toUpperCase()}_RPC`, `http://127.0.0.1:1/${r}`]));
  it('reads urls, threshold and fee; the threshold defaults to a whole default job, as the health check does', () => {
    const env = { ...urls, ARTIST_MIN_BALANCE_SHANNONS: '5' };
    expect(parseRebalanceEnv(env)).toMatchObject({ minBalance: 5, hubFeePpm: 50_000, urls: { w3: 'http://127.0.0.1:1/w3' } });
    expect(parseRebalanceEnv({ ...urls, PRICE_PER_FRAME_SHANNONS: '1000' }).minBalance).toBe(24_000);
    expect(() => parseRebalanceEnv(urls)).toThrow(/ARTIST_MIN_BALANCE_SHANNONS is missing/);
    expect(() => parseRebalanceEnv({ ...env, HUB_FEE_PPM: 'x', FNN_HUB_RPC: '' })).toThrow(/FNN_HUB_RPC is missing; HUB_FEE_PPM must be a decimal integer/);
  });
});

describe('scripts/rebalance.ts', () => {
  const script = fileURLToPath(new URL('../scripts/rebalance.ts', import.meta.url));
  /** Runs the script against five fake nodes served over JSON-RPC on 127.0.0.1. */
  async function run(args: string[], env: Record<string, string> = {}, prep: (s: ReturnType<typeof stand>) => void = () => {}) {
    const s = stand();
    prep(s);
    const served = await Promise.all(ROLES.map((r) => serveFnn(s.nodes[r])));
    const rpc = Object.fromEntries(ROLES.map((r, i) => [`FNN_${r.toUpperCase()}_RPC`, served[i]!.url]));
    try {
      const { code, stdout, stderr } = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        execFile(process.execPath, [script, ...args], { env: { ...rpc, ARTIST_MIN_BALANCE_SHANNONS: String(500 * CKB), ...env }, timeout: 20_000 },
          (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, stdout, stderr }));
      });
      return { s, code, stdout, stderr, out: stdout + stderr };
    } finally {
      await Promise.all(served.map((x) => x.close()));
    }
  }

  it('--dry-run prints roles and amounts, pays nothing, exits 0', async () => {
    const { s, code, stdout, out } = await run(['--dry-run']);
    expect(code).toBe(0);
    expect(stdout).toMatch(/^artist 10000000000 -> 10000000000 shannons, below the threshold or forced\nw1\tskipped\tamount \d+\tfee \d+\tdry run\n/);
    expect(sent(s)).toBe(0);
    expect(out).not.toMatch(/0x|fibt|127\.0\.0\.1/i);
  });

  it('pays and exits 0; a failed payment exits 1', async () => {
    const ok = await run([]);
    expect(ok.code).toBe(0);
    expect(ok.stdout).toMatch(/w3\tpaid/);
    const bad = await run([], { HUB_FEE_PPM: '1000' }); // the Hub really takes 5 %: no route under the fee limit
    expect(bad.code).toBe(1);
    expect(bad.stdout).toMatch(/w1\tfailed\tamount \d+\tfee 0\tpayment failed/);
    expect(bad.out).not.toMatch(/0x|fibt|no path/i);
  });

  it('an unknown flag, a missing variable or a node error exits 1 before anything is paid; a node error by class, code and masked text', async () => {
    const typo = await run(['--dryrun']);
    expect([typo.code, typo.stderr]).toEqual([1, 'rebalance: usage: npm run rebalance [-- --force] [--dry-run]\n']);
    expect(sent(typo.s)).toBe(0);
    const missing = await run([], { FNN_W2_RPC: '' });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toMatch(/FNN_W2_RPC is missing/);
    const node = await run([], {}, (s) => vi.spyOn(s.nodes.hub, 'node_info').mockRejectedValue(new FnnRpcError(-32000, `Hash256(${'0x'.padEnd(66, 'ab')})`)));
    expect([node.code, node.stderr]).toEqual([1, 'rebalance: FnnRpcError -32000: Hash256(<masked>)\n']);
  });
});
