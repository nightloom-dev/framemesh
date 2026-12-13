import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeFnn } from '../src/fixtures.ts';
import type { Channel, Fnn } from '../src/index.ts';
import { assertNoCoins, NO_COINS_MODE, readNode, type GuardInput } from '../scripts/guard.ts';

const CHAIN = `0x${'44'.repeat(32)}`;
const lockOf = (n: string) => ({ code_hash: `0x${'11'.repeat(32)}`, hash_type: 'type', args: `0x${n.padStart(2, '0').repeat(20)}` });
const NAMES = ['artist', 'hub', 'w1'] as const;

/** Fake CKB RPC: echoes the request id, answers genesis and per-lock capacity (default 0). */
function ckb(opts: { capacity?: Record<string, string>; genesis?: string; status?: number; broken?: boolean } = {}): typeof fetch {
  return async (_u, init) => {
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params: [unknown] };
    if (opts.broken) return new Response('nope');
    let result: unknown;
    if (body.method === 'get_block_hash') result = opts.genesis ?? CHAIN;
    else if (body.method === 'get_cells_capacity') {
      const args = (body.params[0] as { script: { args: string } }).script.args;
      result = { capacity: opts.capacity?.[args] ?? '0x0' };
    } else return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'no' } }));
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: opts.status ?? 200 });
  };
}

const outpoint = `0x${'ab'.repeat(36)}` as const;
const channel = (state: string, channel_outpoint: Channel['channel_outpoint']): Channel =>
  ({ state, channel_outpoint, funding_tx: null }) as unknown as Channel;

/** Nodes of the in-memory net; `lists[name]` replaces what that node lists as channels. */
function input(over: Partial<GuardInput> = {}, lists: Partial<Record<(typeof NAMES)[number], Channel[]>> = {}): GuardInput {
  const net = new FakeFnn();
  const nodes = Object.fromEntries(NAMES.map((n, i) => {
    const base = net.addNode(n);
    const fnn: Fnn = lists[n] ? { ...base, list_channels: async () => lists[n]! } : base;
    return [n, { fnn, lock: lockOf(String(i + 1)), chain_hash: CHAIN }];
  }));
  return { mode: NO_COINS_MODE, ckbRpcUrl: 'http://ckb.invalid/', fetch: ckb(), nodes, ...over };
}

afterEach(() => { vi.useRealTimers(); });

describe('live recorder guard', () => {
  it('clean state proceeds', async () => {
    await expect(assertNoCoins(input())).resolves.toBeUndefined();
  });
  it('refuses without the explicit no-coins mode argument', async () => {
    await expect(assertNoCoins(input({ mode: undefined }))).rejects.toThrow(/--no-coins/);
    await expect(assertNoCoins(input({ mode: '--other' }))).rejects.toThrow(/--no-coins/);
  });
  it('refuses when CKB_RPC_URL is missing', async () => {
    await expect(assertNoCoins(input({ ckbRpcUrl: undefined }))).rejects.toThrow(/CKB_RPC_URL/);
  });
  for (const [i, name] of NAMES.entries()) {
    const args = lockOf(String(i + 1)).args;
    it(`refuses when the lock of ${name} holds 100 CKB or more (boundary)`, async () => {
      await expect(assertNoCoins(input({ fetch: ckb({ capacity: { [args]: '0x2540be400' } }) }))).rejects.toThrow(new RegExp(`node ${name} lock holds`));
      await expect(assertNoCoins(input({ fetch: ckb({ capacity: { [args]: '0x2540be3ff' } }) }))).resolves.toBeUndefined();
    });
    it(`refuses when ${name} has a ready channel`, async () => {
      await expect(assertNoCoins(input({}, { [name]: [channel('ChannelReady', outpoint)] }))).rejects.toThrow(new RegExp(`node ${name} has a ready`));
    });
  }
  it('refuses a channel that has an outpoint but is not ready', async () => {
    await expect(assertNoCoins(input({}, { hub: [channel('AwaitingChannelReady', outpoint)] }))).rejects.toThrow(/ready or funded/);
  });
  it('refuses a ready channel that has no outpoint', async () => {
    // not expressible with FakeFnn (its channels always carry an outpoint): a stub list stands in
    await expect(assertNoCoins(input({}, { w1: [channel('ChannelReady', null)] }))).rejects.toThrow(/ready or funded/);
  });
  it('accepts a negotiating channel without an outpoint', async () => {
    await expect(assertNoCoins(input({}, { artist: [channel('NegotiatingFunding', null)] }))).resolves.toBeUndefined();
  });
  it('refuses when the CKB endpoint is another chain than the nodes', async () => {
    await expect(assertNoCoins(input({ fetch: ckb({ genesis: `0x${'55'.repeat(32)}` }) }))).rejects.toThrow(/not the chain/);
  });
  it('refuses on indexer errors and unexpected answers', async () => {
    await expect(assertNoCoins(input({ fetch: ckb({ status: 500 }) }))).rejects.toThrow();
    await expect(assertNoCoins(input({ fetch: ckb({ broken: true }) }))).rejects.toThrow();
    await expect(assertNoCoins(input({ fetch: ckb({ capacity: { [lockOf('1').args]: '12' } }) }))).rejects.toThrow(/unexpected/);
    await expect(assertNoCoins(input({ fetch: async () => { throw new Error('down'); } }))).rejects.toThrow();
  });
  it('refuses when the indexer stalls (timeout, fake timers)', async () => {
    vi.useFakeTimers();
    const stalled: typeof fetch = (_u, init) =>
      new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    const done = expect(assertNoCoins(input({ fetch: stalled, timeout_ms: 5_000 }))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(5_000);
    await done;
  });
  it('asks the indexer for the lock script as a read-only search key', async () => {
    const seen: { method: string; params: unknown[] }[] = [];
    const f: typeof fetch = async (u, init) => { seen.push(JSON.parse(String(init?.body))); return ckb()(u, init); };
    await assertNoCoins(input({ fetch: f }));
    expect(seen.filter((s) => s.method === 'get_cells_capacity')[0]?.params).toEqual([{ script: lockOf('1'), script_type: 'lock' }]);
    expect(seen.some((s) => s.method === 'get_block_hash')).toBe(true);
  });
  it('readNode refuses a node_info without a funding lock or chain hash', () => {
    expect(readNode({ default_funding_lock_script: lockOf('1'), chain_hash: CHAIN })).toEqual({ lock: lockOf('1'), chain_hash: CHAIN });
    expect(() => readNode({ chain_hash: CHAIN })).toThrow(/default_funding_lock_script/);
    expect(() => readNode({ default_funding_lock_script: lockOf('1') })).toThrow(/chain_hash/);
  });
});
