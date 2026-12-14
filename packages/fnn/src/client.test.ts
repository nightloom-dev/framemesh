import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFnn, createRpc, FnnBadBodyError, FnnHttpError, FnnNetworkError, FnnRangeError, FnnRpcError, FnnShapeError,
  FnnDuplicateAttrError, FnnTimeoutError, isChannelReady, paidPreimage, readNodeId, readSafeInt, writeQuantity,
} from './index.ts';
import { loadFixture } from './fixtures.ts';
import { join } from 'node:path';

const fx = (m: string) => loadFixture(join(import.meta.dirname, '..', 'fixtures', 'reference', `${m}.json`));
const PK = `02${'02'.repeat(32)}`;
const H = (b: string): `0x${string}` => `0x${b.repeat(32)}`;

interface Sent { method: string; params: unknown[]; id: number }
/** A fake fetch: records the request and answers `reply(sent)` as an http Response. */
function fakeFetch(reply: (s: Sent) => Response | Promise<Response>) {
  const sent: Sent[] = [];
  const f = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const s = JSON.parse(String(init?.body)) as Sent;
    sent.push(s);
    return reply(s);
  });
  return { f: f as unknown as typeof fetch, sent };
}
const ok = (id: number, result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }));

afterEach(() => vi.useRealTimers());

describe('request encoding', () => {
  it('encodes every method as the wire expects', async () => {
    const { f, sent } = fakeFetch((s) => ok(s.id, fx(s.method).response));
    const fnn = createFnn('http://127.0.0.1:1', { fetch: f });
    const id = `0x${PK}` as const;
    await fnn.node_info();
    await fnn.connect_peer({ node_id: id, save: true });
    await fnn.list_peers();
    await fnn.open_channel({ node_id: id, funding_amount: 100_000_000, public: true, tlc_fee_proportional_millionths: 50000 });
    await fnn.accept_channel({ temporary_channel_id: H('55'), funding_amount: 1 });
    await fnn.list_channels({ node_id: id, include_closed: false });
    await fnn.update_channel({ channel_id: H('33'), tlc_fee_proportional_millionths: 50000 });
    await fnn.new_invoice({ amount: 10_000, currency: 'Fibt', description: 'j:0', payment_preimage: H('22'), hash_algorithm: 'sha256' });
    await fnn.parse_invoice('fibt100000n1fakeinvoice');
    await fnn.send_payment({ invoice: 'fibt100000n1fakeinvoice', max_fee_amount: 125, max_fee_rate: 50 });
    await fnn.get_payment(H('11'));
    expect(sent.map((s) => [s.method, s.params])).toEqual([
      ['node_info', []],
      ['connect_peer', [{ pubkey: PK, save: true }]],
      ['list_peers', []],
      ['open_channel', [{ pubkey: PK, funding_amount: '0x5f5e100', public: true, tlc_fee_proportional_millionths: '0xc350' }]],
      ['accept_channel', [{ temporary_channel_id: H('55'), funding_amount: '0x1' }]],
      ['list_channels', [{ pubkey: PK, include_closed: false }]],
      ['update_channel', [{ channel_id: H('33'), tlc_fee_proportional_millionths: '0xc350' }]],
      ['new_invoice', [{ amount: '0x2710', currency: 'Fibt', description: 'j:0', payment_preimage: H('22'), hash_algorithm: 'sha256' }]],
      ['parse_invoice', [{ invoice: 'fibt100000n1fakeinvoice' }]],
      ['send_payment', [{ invoice: 'fibt100000n1fakeinvoice', max_fee_amount: '0x7d', max_fee_rate: '0x32' }]],
      ['get_payment', [{ payment_hash: H('11') }]],
    ]);
  });

  it('rejects amounts it cannot carry', async () => {
    const { f } = fakeFetch((s) => ok(s.id, null));
    const fnn = createFnn('http://x', { fetch: f });
    await expect(fnn.send_payment({ invoice: 'i', max_fee_amount: 2 ** 53 })).rejects.toThrow(FnnRangeError);
    await expect(fnn.send_payment({ invoice: 'i', max_fee_amount: -1 })).rejects.toThrow(FnnRangeError);
    expect(() => writeQuantity(1.5, 'x')).toThrow(FnnRangeError);
  });
});

describe('response decoding', () => {
  it('normalises node ids: 0x / 0X / none, any case; wrong length is an error', () => {
    const id = 'AB'.repeat(33);
    for (const v of [id, `0x${id}`, `0X${id}`, id.toLowerCase()]) expect(readNodeId(v, 'id')).toBe(`0x${id.toLowerCase()}`);
    expect(() => readNodeId('0xab', 'id')).toThrow();
  });

  it('parses hex quantities and rejects above 2^53', () => {
    expect(readSafeInt('0x2710', 'x')).toBe(10_000);
    expect(readSafeInt('0x1fffffffffffff', 'x')).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => readSafeInt('0x20000000000000', 'x')).toThrow(FnnRangeError);
    expect(() => readSafeInt('10000', 'x')).toThrow(FnnShapeError);
    expect(() => readSafeInt('0x', 'x')).toThrow(FnnShapeError);
  });

  it('reads a paid invoice: preimage, status, payee key', async () => {
    const { f } = fakeFetch((s) => ok(s.id, fx(s.method).response));
    const fnn = createFnn('http://x', { fetch: f });
    const inv = await fnn.parse_invoice('fibt100000n1fakeinvoice');
    expect(inv).toMatchObject({ amount: 10_000, hash_algorithm: 'sha256', description: 'job1:0', payee_node_id: `0x${'02'.repeat(33)}`, expiry_seconds: 3600 });
    const p = await fnn.get_payment(H('11'));
    expect(p).toMatchObject({ status: 'Success', fee: 125, preimage: H('22') });
    expect(paidPreimage(p)).toBe(H('22'));
    expect(() => paidPreimage({ ...p, preimage: null })).toThrow(FnnShapeError);
    expect(() => paidPreimage({ ...p, status: 'Inflight' })).toThrow(FnnShapeError);
  });

  it('reads creation time and signature; refuses a repeated attribute we read; timestamp is strict', async () => {
    const base = fx('parse_invoice').response as { invoice: { signature: unknown; data: { timestamp: unknown; attrs: object[] } } };
    const parse = async (r: unknown) => createFnn('http://x', { fetch: fakeFetch((q) => ok(q.id, r)).f }).parse_invoice('i');
    expect(await parse(base)).toMatchObject({ created_at_ms: 0x19b0000000000, signed: false });
    const signed = structuredClone(base);
    signed.invoice.signature = 'abcd';
    expect((await parse(signed)).signed).toBe(true);
    expect(await parse(base)).toMatchObject({ has_udt_script: false });
    const udt = structuredClone(base);
    udt.invoice.data.attrs.push({ udt_script: '0x00' });
    expect(await parse(udt)).toMatchObject({ has_udt_script: true });
    const udtNull = structuredClone(base);
    udtNull.invoice.data.attrs.push({ udt_script: null });
    expect(await parse(udtNull)).toMatchObject({ has_udt_script: true }); // present is enough, whatever the value
    // every kind the node's builder forbids to repeat (invoice_impl.rs), each appended twice
    for (const attr of [
      { final_htlc_timeout: '0x1' }, { final_htlc_minimum_expiry_delta: '0x1' }, { expiry_time: '0x1' }, { description: 'x' },
      { fallback_addr: 'x' }, { udt_script: '0x00' }, { payee_public_key: PK }, { hash_algorithm: 'ckb_hash' },
      { feature: [] }, { payment_secret: 'x' },
    ]) {
      const dup = structuredClone(base);
      dup.invoice.data.attrs.push(attr, attr);
      await expect(parse(dup)).rejects.toThrow(FnnDuplicateAttrError);
    }
    const noTs = structuredClone(base);
    noTs.invoice.data.timestamp = '0x20000000000000'; // above 2^53
    await expect(parse(noTs)).rejects.toThrow(FnnRangeError);
    noTs.invoice.data.timestamp = 5;
    await expect(parse(noTs)).rejects.toThrow(FnnShapeError);
    delete (noTs.invoice.data as { timestamp?: unknown }).timestamp; // missing is not optional
    await expect(parse(noTs)).rejects.toThrow(FnnShapeError);
  });

  it('accepts a node id with and without 0x, in any case', async () => {
    const mk = (pk: string) => ({ peers: [{ pubkey: pk, address: 'a' }] });
    for (const pk of [PK, `0x${PK}`, PK.toUpperCase()]) {
      const { f } = fakeFetch((s) => ok(s.id, mk(pk)));
      expect((await createFnn('http://x', { fetch: f }).list_peers())[0]?.node_id).toBe(`0x${PK}`);
    }
  });

  it('missing hash_algorithm attribute means ckb_hash; missing payee means null', async () => {
    const r = fx('parse_invoice').response as { invoice: { data: { attrs: unknown[] } } };
    const bare = { invoice: { ...r.invoice, data: { ...r.invoice.data, attrs: [] } } };
    const { f } = fakeFetch((s) => ok(s.id, bare));
    expect(await createFnn('http://x', { fetch: f }).parse_invoice('a')).toMatchObject({ hash_algorithm: 'ckb_hash', payee_node_id: null, description: null });
  });

  it('isChannelReady tolerates casing', () => {
    expect(isChannelReady({ state: 'ChannelReady' })).toBe(true);
    expect(isChannelReady({ state: 'CHANNEL_READY' })).toBe(true);
    expect(isChannelReady({ state: 'AwaitingChannelReady' })).toBe(false);
  });
});

describe('failure kinds are distinct', () => {
  const call = (res: () => Response | Promise<Response>, extra = {}) =>
    createRpc('http://x', { fetch: fakeFetch(res).f, ...extra })('node_info', null);

  it('JSON-RPC error', async () => {
    const e = await call(() => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad', data: 'd' } }))).catch((x) => x);
    expect(e).toBeInstanceOf(FnnRpcError);
    expect(e).toMatchObject({ code: -32602, data: 'd' });
  });
  it('non-200', async () => {
    const e = await call(() => new Response('nope', { status: 502 })).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FnnHttpError);
    expect((e as FnnHttpError).status).toBe(502);
  });
  it('body that is not JSON, or not an answer to this request', async () => {
    await expect(call(() => new Response('<html>'))).rejects.toThrow(FnnBadBodyError);
    await expect(call(() => new Response(JSON.stringify({ id: 99, result: 1 })))).rejects.toThrow(FnnBadBodyError);
    await expect(call(() => new Response(JSON.stringify({ id: 1 })))).rejects.toThrow(FnnBadBodyError);
  });
  it('connection failure', async () => {
    await expect(call(() => { throw new TypeError('fetch failed'); })).rejects.toThrow(FnnNetworkError);
  });
  it('timeout, with fake timers, on a request that never answers', async () => {
    vi.useFakeTimers();
    const hang = (_u: unknown, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(init.signal?.reason)));
    const p = createRpc('http://x', { fetch: hang as unknown as typeof fetch, timeout_ms: 5000 })('node_info', null);
    const assertion = expect(p).rejects.toBeInstanceOf(FnnTimeoutError);
    await vi.advanceTimersByTimeAsync(5000);
    await assertion;
  });
  it('error text never carries the frame key, on a JSON-RPC error answer and on a timeout', async () => {
    const req = { amount: 1, currency: 'Fibt' as const, payment_preimage: H('77') };
    const { f } = fakeFetch((s) => new Response(JSON.stringify({ id: s.id, error: { code: -32602, message: 'invalid params' } })));
    const e = await createFnn('http://x', { fetch: f }).new_invoice(req).catch((x: unknown) => x) as FnnRpcError;
    expect(e).toBeInstanceOf(FnnRpcError);
    expect(`${e.message} ${e.stack}`).not.toContain('77777777');

    vi.useFakeTimers();
    const hang = (_u: unknown, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init?.signal?.addEventListener('abort', () => rej(init.signal?.reason)));
    const p = createFnn('http://x', { fetch: hang as unknown as typeof fetch, timeout_ms: 100 }).new_invoice(req).catch((x: unknown) => x);
    await vi.advanceTimersByTimeAsync(100);
    const t = await p as Error;
    expect(t).toBeInstanceOf(FnnTimeoutError);
    expect(`${t.message} ${t.stack}`).not.toContain('77777777');
  });
  it('rejects ids and hashes of the wrong length', async () => {
    const bad = (pk: string) => fakeFetch((s) => ok(s.id, { peers: [{ pubkey: pk, address: 'a' }] })).f;
    await expect(createFnn('http://x', { fetch: bad('02'.repeat(32)) }).list_peers()).rejects.toThrow(FnnShapeError);
    await expect(createFnn('http://x', { fetch: bad('02'.repeat(34)) }).list_peers()).rejects.toThrow(FnnShapeError);
    const { f } = fakeFetch((s) => ok(s.id, { channel_id: `0x${'33'.repeat(31)}` }));
    await expect(createFnn('http://x', { fetch: f }).accept_channel({ temporary_channel_id: H('55'), funding_amount: 1 })).rejects.toThrow(FnnShapeError);
  });
  it('writes hex numbers the way the node parses them: 0x, no leading zeros, 0x0 for zero', () => {
    expect([0, 1, 15, 16, 255, 10_000].map((n) => writeQuantity(n, 'x'))).toEqual(['0x0', '0x1', '0xf', '0x10', '0xff', '0x2710']);
  });
  it('a malformed answer of the right JSON-RPC kind is a shape error', async () => {
    const { f } = fakeFetch((s) => ok(s.id, { peers: [{ pubkey: 'zz', address: 'a' }] }));
    await expect(createFnn('http://x', { fetch: f }).list_peers()).rejects.toThrow(FnnShapeError);
  });
});
