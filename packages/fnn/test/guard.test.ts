import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeFnn } from '../src/fixtures.ts';
import type { Channel, Fnn } from '../src/index.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertNoCoins, assertPudge, guarded, NO_COINS_MODE, PAY_MODE, PUDGE_CHAIN_HASH, readNode, type GuardInput } from '../scripts/guard.ts';

const CHAIN = PUDGE_CHAIN_HASH;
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

const PAY_CHAIN = PUDGE_CHAIN_HASH;
const payInput = (over: Partial<GuardInput> = {}, chain: Record<string, string> = {}): GuardInput => {
  const g = input({ mode: PAY_MODE, fetch: ckb({ genesis: PAY_CHAIN }), ...over });
  for (const [n, node] of Object.entries(g.nodes)) node.chain_hash = chain[n] ?? PAY_CHAIN;
  return g;
};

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
  it('--no-coins pins Pudge too: nodes of another chain are refused even when the CKB endpoint agrees with them', async () => {
    const other = `0x${'44'.repeat(32)}`;
    const g = input({ fetch: ckb({ genesis: other }) });
    for (const n of Object.values(g.nodes)) n.chain_hash = other;
    await expect(assertNoCoins(g)).rejects.toThrow(/not on the CKB test network/);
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
  it('asks the CKB endpoint for block 0x0 (the genesis), and nothing else without a lock', async () => {
    const seen: { method: string; params: unknown[] }[] = [];
    const f: typeof fetch = async (u, init) => { seen.push(JSON.parse(String(init?.body))); return ckb()(u, init); };
    await assertNoCoins(input({ fetch: f }));
    expect(seen.find((s) => s.method === 'get_block_hash')?.params).toEqual(['0x0']);
  });
  it('refuses when only one node of three is on another chain', async () => {
    for (const name of NAMES) {
      const g = input();
      g.nodes[name]!.chain_hash = `0x${'66'.repeat(32)}`;
      await expect(assertNoCoins(g)).rejects.toThrow(new RegExp(`node ${name} is not on the CKB test network`));
    }
  });
  it('readNode refuses a node_info without a funding lock or chain hash', () => {
    expect(readNode({ default_funding_lock_script: lockOf('1'), chain_hash: CHAIN })).toEqual({ lock: lockOf('1'), chain_hash: CHAIN });
    expect(() => readNode({ chain_hash: CHAIN })).toThrow(/default_funding_lock_script/);
    expect(() => readNode({ default_funding_lock_script: lockOf('1') })).toThrow(/chain_hash/);
  });
});

describe('live recorder guard, --pay mode (Pudge only)', () => {
  it('passes on Pudge, with funded nodes and ready channels', async () => {
    const g = payInput({}, {});
    g.nodes.hub!.fnn = { ...g.nodes.hub!.fnn, list_channels: async () => [channel('ChannelReady', outpoint)] };
    await expect(assertPudge(g)).resolves.toBeUndefined();
  });
  it('refuses without the --pay argument and without CKB_RPC_URL', async () => {
    await expect(assertPudge(payInput({ mode: undefined }))).rejects.toThrow(/--pay/);
    await expect(assertPudge(payInput({ mode: NO_COINS_MODE }))).rejects.toThrow(/--pay/);
    await expect(assertPudge(payInput({ ckbRpcUrl: undefined }))).rejects.toThrow(/CKB_RPC_URL/);
  });
  it('refuses a node of any other chain, one of three is enough (a mainnet node, a devnet)', async () => {
    for (const name of NAMES) {
      await expect(assertPudge(payInput({}, { [name]: `0x${'66'.repeat(32)}` }))).rejects.toThrow(new RegExp(`node ${name} is not on the CKB test network`));
    }
  });
  it('refuses when the CKB endpoint is not Pudge, and when it fails', async () => {
    await expect(assertPudge(payInput({ fetch: ckb({ genesis: `0x${'66'.repeat(32)}` }) }))).rejects.toThrow(/not the chain/);
    await expect(assertPudge(payInput({ fetch: ckb({ status: 500 }) }))).rejects.toThrow();
  });
});

describe('the recorder runs the guard before every call that moves coins', () => {
  const node = () => new FakeFnn().addNode('a');
  it('guarded: send_payment and open_channel run the guard first, every time; a refusing guard stops the call', async () => {
    const order: string[] = [];
    const inner = node();
    const spy: Fnn = {
      ...inner,
      send_payment: async () => { order.push('send'); throw new Error('stop'); },
      open_channel: async () => { order.push('open'); throw new Error('stop'); },
      accept_channel: async () => { order.push('accept'); throw new Error('stop'); },
    };
    const g = guarded(spy, async () => { order.push('guard'); });
    await g.send_payment({ invoice: 'x', max_fee_amount: 1 }).catch(() => {});
    await g.open_channel({ node_id: '0x02', funding_amount: 1 }).catch(() => {});
    await g.send_payment({ invoice: 'x', max_fee_amount: 1 }).catch(() => {});
    await g.accept_channel({ temporary_channel_id: '0x02', funding_amount: 1 }).catch(() => {});
    expect(order).toEqual(['guard', 'send', 'guard', 'open', 'guard', 'send', 'guard', 'accept']);
    const refused = guarded(spy, async () => { throw new Error('guard: no'); });
    await expect(refused.send_payment({ invoice: 'x', max_fee_amount: 1 })).rejects.toThrow(/guard: no/);
    await expect(refused.open_channel({ node_id: '0x02', funding_amount: 1 })).rejects.toThrow(/guard: no/);
    await expect(refused.accept_channel({ temporary_channel_id: '0x02', funding_amount: 1 })).rejects.toThrow(/guard: no/);
    expect(order).toHaveLength(8); // the calls themselves never ran
  });
  const src = () => readFileSync(join(import.meta.dirname, '..', 'scripts', 'record-live.ts'), 'utf8');
  it('the recorder script drives its nodes only through guarded(), and never names a coin-moving method as a string', () => {
    expect(src()).toMatch(/guarded\(node\(n\), guard\)/);
    // a raw call such as raw(n)('send_payment', {...}) or rawRecorded(n)("open_channel", ...), or a template string
    expect(src()).not.toMatch(/['"`](send_payment|open_channel|accept_channel)['"`]/);
    expect(src().match(/createFnn\(/g)).toHaveLength(2); // the recording `node()` and the read-only `plain`
  });
  it('the unguarded `plain` clients are only ever asked node_info and list_channels', () => {
    const used = [...src().matchAll(/\bplain(?:\.\w+|\[[^\]]+\])\.(\w+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    for (const m of used) expect(['node_info', 'list_channels']).toContain(m);
    expect(src()).toMatch(/Record<Name, Pick<Fnn, 'node_info' \| 'list_channels'>>/);
  });
});
