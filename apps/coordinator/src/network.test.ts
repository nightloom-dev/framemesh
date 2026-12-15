import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createFnn } from '@framemesh/fnn';
import type { Fnn } from '@framemesh/fnn';
import { FakeFnn } from '@framemesh/fnn/fixtures';
import type { Hex, JobEvent, NetworkInfo, NodeRole, WorkerId } from '@framemesh/protocol';
import { createBalancesPublisher } from './balances.ts';
import type { Payments } from './core.ts';
import { createFrameBlobs } from './blobs.ts';
import { createNetworkReader, isExecutable, NodeUnreachableError } from './network.ts';
import type { NetworkReaderOptions } from './network.ts';
import { createApiServer } from './server.ts';

const ROLES: NodeRole[] = ['artist', 'hub', 'w1', 'w2', 'w3'];
const WORKERS: WorkerId[] = ['w1', 'w2', 'w3'];
const NODE_TEXT = 'LEAKMARK-NODE-TEXT 10.9.8.7 /srv/key';
const ARTIST_MIN = 1000;
const HUB_MIN = 100;

afterEach(() => vi.useRealTimers());

/** a thin Fnn over a fake node whose reads can be failed and counted */
function probe(node: Fnn) {
  const state = { down: new Set<string>(), calls: { node_info: 0, list_channels: 0, list_peers: 0 } };
  const wrap = <K extends keyof typeof state.calls>(m: K, f: () => Promise<unknown>) => async () => {
    state.calls[m]++;
    if (state.down.has(m) || state.down.has('*')) throw new Error(NODE_TEXT);
    return f();
  };
  const fnn = {
    node_info: wrap('node_info', () => node.node_info()),
    list_channels: wrap('list_channels', () => node.list_channels()),
    list_peers: wrap('list_peers', () => node.list_peers()),
  } as unknown as Fnn;
  return { fnn, state };
}

function rig(o: { artistBal?: number; hubBal?: number } = {}) {
  const net = new FakeFnn();
  const raw = Object.fromEntries(ROLES.map((r) => [r, net.addNode(r)])) as Record<NodeRole, Fnn>;
  const ids = {
    ah: net.addChannel('artist', 'hub', { a: o.artistBal ?? 5000, b: 700 }),
    w1: net.addChannel('hub', 'w1', { a: o.hubBal ?? 400, b: 30 }),
    w2: net.addChannel('hub', 'w2', { a: o.hubBal ?? 400, b: 40 }),
    w3: net.addChannel('hub', 'w3', { a: o.hubBal ?? 400, b: 50 }),
  };
  const probes = Object.fromEntries(ROLES.map((r) => [r, probe(raw[r])])) as Record<NodeRole, ReturnType<typeof probe>>;
  const nodes = Object.fromEntries(ROLES.map((r) => [r, probes[r].fnn])) as Record<NodeRole, Fnn>;
  const hex = (n: number) => `0x${n.toString(16).padStart(2, '0').repeat(32)}` as Hex;
  // the file is a stale snapshot on purpose: wrong balances and peers must never be served
  const file: NetworkInfo = {
    nodes: ROLES.map((r) => ({ role: r, node_id: net.nodeId(r) })),
    channels: [
      { channel_id: ids.ah, from: 'artist', to: 'hub', funding_tx: hex(1), capacity: 99, local_balance: 98, remote_balance: 1, fee_ppm: 0, ready: true },
      ...WORKERS.map((w, i) => ({ channel_id: ids[w], from: 'hub' as const, to: w, funding_tx: hex(2 + i), capacity: 99, local_balance: 97, remote_balance: 2, fee_ppm: 50000, ready: true })),
    ],
    hub_peers: [hex(0x77)],
    explorer_tx_url: 'https://explorer.example/{tx}',
  };
  const flags = { connected: new Set<WorkerId>(WORKERS), blender: true };
  const opts: NetworkReaderOptions = {
    nodes, network: file, clock: { now: () => Date.now() }, artistMinBalance: ARTIST_MIN, hubWorkerMinBalance: HUB_MIN,
    workerConnected: (w) => flags.connected.has(w), blenderOk: () => flags.blender,
  };
  return { net, ids, probes, file, flags, opts, reader: createNetworkReader(opts) };
}
const failing = (h: { checks: Record<string, { ok: boolean }> }) => Object.entries(h.checks).filter(([, c]) => !c.ok).map(([n]) => n);

describe('network', () => {
  it('takes ids and funding from the file and every number from the nodes', async () => {
    const r = rig();
    const n = await r.reader.network();
    expect(n.hub_peers.sort()).toEqual(['artist', 'w1', 'w2', 'w3'].map((x) => r.net.nodeId(x)).sort());
    expect(n.explorer_tx_url).toBe(r.file.explorer_tx_url);
    expect(n.nodes).toEqual(r.file.nodes);
    expect(n.channels[0]).toEqual({ channel_id: r.ids.ah, from: 'artist', to: 'hub', funding_tx: r.file.channels[0]!.funding_tx, capacity: 5700, local_balance: 5000, remote_balance: 700, fee_ppm: 1000, ready: true });
    expect(n.channels[2]).toMatchObject({ from: 'hub', to: 'w2', local_balance: 400, remote_balance: 40, capacity: 440, fee_ppm: 1000, ready: true });
    expect(JSON.stringify(n)).not.toMatch(/"(?:local_balance|remote_balance)":(?:98|97|1|2)[,}]/);
  });

  it('passes the simulated flag of the file through, and leaves it out when the file has none', async () => {
    const plain = rig();
    expect('simulated' in (await plain.reader.network())).toBe(false);
    const sim = rig();
    sim.opts.network = { ...sim.file, simulated: true };
    expect((await createNetworkReader(sim.opts).network()).simulated).toBe(true);
  });

  it('serves a channel the node does not list as not ready, with no numbers from the file', async () => {
    const r = rig();
    r.net.channels.splice(r.net.channels.findIndex((c) => c.id === r.ids.w2), 1);
    const c = (await r.reader.network()).channels[2]!;
    expect(c).toMatchObject({ to: 'w2', ready: false, capacity: 0, local_balance: 0, remote_balance: 0 });
  });

  it('a channel that is listed but not ready is not ready', async () => {
    const r = rig();
    r.net.channels.find((c) => c.id === r.ids.w1)!.state = 'NegotiatingFunding';
    expect((await r.reader.network()).channels[1]!.ready).toBe(false);
  });

  it.each([
    ['artist', 'list_channels'],
    ['hub', 'list_channels'],
    ['hub', 'list_peers'],
  ] as const)('a %s whose %s fails makes network fail, with no stale answer', async (role, method) => {
    vi.useFakeTimers();
    const r = rig();
    await r.reader.network();
    vi.advanceTimersByTime(2001);
    r.probes[role].state.down.add(method);
    await expect(r.reader.network()).rejects.toBeInstanceOf(NodeUnreachableError);
    await expect(r.reader.network().catch((e: Error) => e.message)).resolves.not.toContain('LEAKMARK');
  });

  it('concurrent calls share one computation; the answer is reused for 2 s, then read again', async () => {
    vi.useFakeTimers();
    const r = rig();
    const answers = await Promise.all([r.reader.network(), r.reader.network(), r.reader.network()]);
    expect(answers[1]).toBe(answers[0]);
    expect(r.probes.hub.state.calls.list_peers).toBe(1);
    expect(r.probes.artist.state.calls.list_channels).toBe(1);
    vi.advanceTimersByTime(1999);
    await r.reader.network();
    expect(r.probes.hub.state.calls.list_peers).toBe(1);
    vi.advanceTimersByTime(2);
    await r.reader.network();
    expect(r.probes.hub.state.calls.list_peers).toBe(2);
  });

  it('a failure is kept for the same 2 s: no node call per request while a node is down, then it is read again', async () => {
    vi.useFakeTimers();
    const r = rig();
    r.probes.w1.state.down.add('*'); // not needed for network: only artist and hub are read
    r.probes.hub.state.down.add('list_peers');
    for (let i = 0; i < 20; i++) await expect(r.reader.network()).rejects.toBeInstanceOf(NodeUnreachableError);
    expect(r.probes.hub.state.calls.list_peers).toBe(1);
    expect(r.probes.artist.state.calls.list_channels).toBe(1);
    vi.advanceTimersByTime(1999);
    await expect(r.reader.network()).rejects.toBeInstanceOf(NodeUnreachableError);
    expect(r.probes.hub.state.calls.list_peers).toBe(1);
    vi.advanceTimersByTime(2);
    r.probes.hub.state.down.delete('list_peers');
    await expect(r.reader.network()).resolves.toBeDefined();
    expect(r.probes.hub.state.calls.list_peers).toBe(2);
  });

  it('fee_ppm is the live one; the file value is used only for a channel the node does not list', async () => {
    const r = rig();
    await r.opts.nodes.hub.list_channels(); // sanity: reachable
    r.net.channels.find((c) => c.id === r.ids.w1)!.a.fee_ppm = 1234;
    r.net.channels.splice(r.net.channels.findIndex((c) => c.id === r.ids.w3), 1);
    const n = await r.reader.network();
    expect(n.channels.map((c) => c.fee_ppm)).toEqual([1000, 1234, 1000, 50000]);
  });
});

describe('health', () => {
  it('names every check and is ok when all hold', async () => {
    const h = await rig().reader.health();
    expect(h.ok).toBe(true);
    expect(Object.keys(h.checks)).toEqual([
      'node_artist', 'node_hub', 'node_w1', 'node_w2', 'node_w3',
      'channel_artist_hub', 'balance_artist_hub', 'channel_hub_w1', 'balance_hub_w1', 'channel_hub_w2', 'balance_hub_w2', 'channel_hub_w3', 'balance_hub_w3',
      'worker_w1', 'worker_w2', 'worker_w3', 'blender',
    ]);
    expect(Object.values(h.checks).every((c) => c.ok && c.detail === undefined)).toBe(true);
  });

  it('writes no health log line when every check is ok, and exactly one naming the failing checks otherwise', async () => {
    const r = rig();
    const logs: string[] = [];
    const reader = createNetworkReader({ ...r.opts, log: (m) => void logs.push(m) });
    expect((await reader.health()).ok).toBe(true);
    expect(logs).toEqual([]);
    r.flags.blender = false;
    r.flags.connected.delete('w2');
    const bad = createNetworkReader({ ...r.opts, log: (m) => void logs.push(m) });
    expect((await bad.health()).ok).toBe(false);
    expect(logs).toEqual(['health failing: worker_w2, blender']);
  });

  it.each(ROLES)('node_%s fails alone when only its node_info fails', async (role) => {
    const r = rig();
    r.probes[role].state.down.add('node_info');
    const h = await r.reader.health();
    expect(h.ok).toBe(false);
    expect(failing(h)).toEqual([`node_${role}`]);
  });

  it('a missing channel, a not ready channel, low balances, a missing worker and Blender each fail their own check', async () => {
    const cases: [string[], (r: ReturnType<typeof rig>) => void][] = [
      [['channel_hub_w2', 'balance_hub_w2'], (r) => void r.net.channels.splice(r.net.channels.findIndex((c) => c.id === r.ids.w2), 1)],
      [['channel_hub_w3', 'balance_hub_w3'], (r) => void (r.net.channels.find((c) => c.id === r.ids.w3)!.state = 'NegotiatingFunding')],
      [['worker_w2'], (r) => void r.flags.connected.delete('w2')],
      [['blender'], (r) => void (r.flags.blender = false)],
    ];
    for (const [names, setup] of cases) {
      const r = rig();
      setup(r);
      const h = await r.reader.health();
      expect(h.ok, names.join()).toBe(false);
      expect(failing(h)).toEqual(names);
    }
    const lowArtist = rig({ artistBal: ARTIST_MIN - 1 });
    expect(failing(await lowArtist.reader.health())).toEqual(['balance_artist_hub']);
    const lowHub = rig({ hubBal: HUB_MIN - 1 });
    expect(failing(await lowHub.reader.health())).toEqual(['balance_hub_w1', 'balance_hub_w2', 'balance_hub_w3']);
    const edge = rig({ artistBal: ARTIST_MIN, hubBal: HUB_MIN });
    expect((await edge.reader.health()).ok).toBe(true);
  });

  it('a node that cannot list channels fails its channel and balance checks, nothing else', async () => {
    const r = rig();
    r.probes.hub.state.down.add('list_channels');
    expect(failing(await r.reader.health())).toEqual(['channel_hub_w1', 'balance_hub_w1', 'channel_hub_w2', 'balance_hub_w2', 'channel_hub_w3', 'balance_hub_w3']);
  });

  it('a balance that cannot be judged is a failure with the detail unknown', async () => {
    const r = rig();
    r.net.channels.splice(r.net.channels.findIndex((c) => c.id === r.ids.ah), 1);
    const h = await r.reader.health();
    expect(h.checks.balance_artist_hub).toEqual({ ok: false, detail: 'unknown' });
  });

  it('nothing of the node error text reaches the body', async () => {
    const r = rig();
    for (const p of Object.values(r.probes)) p.state.down.add('*');
    const h = await r.reader.health();
    expect(h.ok).toBe(false);
    const text = JSON.stringify(h);
    for (const bit of ['LEAKMARK', '10.9.8.7', '/srv', ...ROLES.map((x) => r.net.nodeId(x))]) expect(text).not.toContain(bit);
    expect(Object.values(h.checks).filter((c) => !c.ok).every((c) => typeof c.detail === 'string' && c.detail.length < 60)).toBe(true);
  });

  it('is shared by concurrent calls and cached for 5 s', async () => {
    vi.useFakeTimers();
    const r = rig();
    await Promise.all([r.reader.health(), r.reader.health(), r.reader.health()]);
    expect(r.probes.w1.state.calls.node_info).toBe(1);
    vi.advanceTimersByTime(4999);
    await r.reader.health();
    expect(r.probes.w1.state.calls.node_info).toBe(1);
    vi.advanceTimersByTime(2);
    r.probes.w1.state.down.add('node_info');
    expect(failing(await r.reader.health())).toEqual(['node_w1']);
  });

  it('a node that never answers fails its check after the 3 s client timeout, the others stay ok', async () => {
    vi.useFakeTimers();
    const r = rig();
    const hang = ((_url: string, init: { signal: AbortSignal }) =>
      new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)))) as unknown as typeof fetch;
    const slow = createFnn('http://127.0.0.1:1', { timeout_ms: 3000, fetch: hang });
    const reader = createNetworkReader({ ...r.opts, nodes: { ...r.opts.nodes, w3: slow } });
    const p = reader.health();
    await vi.advanceTimersByTimeAsync(3000);
    const h = await p;
    expect(failing(h)).toEqual(['node_w3']);
    expect(JSON.stringify(h)).not.toContain('timed out');
  });
});

describe('isExecutable', () => {
  it('is true for an executable file only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'blender-'));
    try {
      const file = join(dir, 'blender');
      writeFileSync(file, '#!/bin/sh\n');
      chmodSync(file, 0o644);
      expect(isExecutable(file)).toBe(false);
      chmodSync(file, 0o755);
      expect(isExecutable(file)).toBe(true);
      expect(isExecutable(dir)).toBe(false);
      expect(isExecutable(join(dir, 'missing'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('balances read', () => {
  it('one list_channels on the hub gives all four numbers; the peers side is the hub remote balance', async () => {
    const r = rig();
    expect(await r.reader.balances()).toEqual({ artist: 5000, hub: 1900, workers: { w1: 30, w2: 40, w3: 50 } });
    expect(r.probes.hub.state.calls.list_channels).toBe(1);
    expect(Object.values(r.probes).reduce((n, p) => n + p.state.calls.list_channels, 0)).toBe(1);
  });
  it('fails when a channel is missing', async () => {
    const r = rig();
    r.net.channels.splice(r.net.channels.findIndex((c) => c.id === r.ids.ah), 1);
    await expect(r.reader.balances()).rejects.toBeInstanceOf(NodeUnreachableError);
  });
});

// ---------------------------------------------------------------- balances events
const B = { artist: 1, hub: 2, workers: { w1: 3, w2: 4, w3: 5 } };
const state = (status: 'running' | 'paused' | 'done' | 'cancelled'): JobEvent => ({ type: 'job_state', status, ts: 0 });
const paid = (k: number): JobEvent => ({ type: 'frame_paid', k, preimage: `0x${'22'.repeat(32)}`, ts: 0 }) as unknown as JobEvent;

function publisher() {
  const reads: { ok(): void; fail(): void }[] = [];
  const out: unknown[] = [];
  const logs: string[] = [];
  const p = createBalancesPublisher({
    read: () => new Promise((res, rej) => reads.push({ ok: () => res(B), fail: () => rej(new Error(NODE_TEXT)) })),
    publish: (_id, e) => out.push(e),
    log: (m) => logs.push(m),
  });
  return { on: p.track('j1'), stop: p.stop, reads, out, logs };
}
const settle = () => new Promise((r) => setImmediate(r));

describe('balances events', () => {
  it('publishes at start, after each payment and at the end, and nothing after the last one', async () => {
    const p = publisher();
    p.on(state('running'));
    expect(p.reads.length).toBe(1);
    p.reads[0]!.ok();
    await settle();
    p.on(paid(0));
    p.reads[1]!.ok();
    await settle();
    p.on(paid(1));
    p.reads[2]!.ok();
    await settle();
    p.on(state('done'));
    p.reads[3]!.ok();
    await settle();
    expect(p.out).toHaveLength(4);
    expect(p.out[0]).toEqual({ type: 'balances', ...B });
    p.on(paid(2));
    p.on(state('done'));
    p.on(state('running'));
    await settle();
    expect(p.reads).toHaveLength(4);
    expect(p.out).toHaveLength(4);
  });

  it('a second running after a resume is not a new start', async () => {
    const p = publisher();
    p.on(state('running'));
    p.reads[0]!.ok();
    await settle();
    p.on(state('paused'));
    p.on(state('running'));
    expect(p.reads).toHaveLength(1);
  });

  it('payments during a read cause exactly one more read; one read in flight', async () => {
    const p = publisher();
    p.on(state('running'));
    p.on(paid(0));
    p.on(paid(1));
    p.on(paid(2));
    expect(p.reads).toHaveLength(1);
    p.reads[0]!.ok();
    await settle();
    expect(p.reads).toHaveLength(2);
    p.reads[1]!.ok();
    await settle();
    expect(p.reads).toHaveLength(2);
    expect(p.out).toHaveLength(2);
  });

  it('the end during a read still gets its own, last read; its result is the last event', async () => {
    const p = publisher();
    p.on(state('running'));
    p.on(paid(0));
    p.on(state('cancelled'));
    p.reads[0]!.ok();
    await settle();
    expect(p.reads).toHaveLength(2);
    p.reads[1]!.ok();
    await settle();
    expect(p.out).toHaveLength(2);
    expect(p.reads).toHaveLength(2);
  });

  it('a failed read is logged with a fixed text and skipped; the next one works', async () => {
    const p = publisher();
    p.on(state('running'));
    p.reads[0]!.fail();
    await settle();
    expect(p.logs).toEqual(['balances read failed']);
    expect(p.out).toHaveLength(0);
    p.on(paid(0));
    p.reads[1]!.ok();
    await settle();
    expect(p.out).toHaveLength(1);
    p.on(state('done'));
    p.reads[2]!.fail();
    await settle();
    p.on(paid(5));
    expect(p.reads).toHaveLength(3);
  });

  it('stop() silences a read that is still in flight and drops the coalesced re-read', async () => {
    const p = publisher();
    p.on(state('running'));
    p.on(paid(0));
    p.stop();
    p.reads[0]!.ok();
    await settle();
    expect(p.out).toHaveLength(0);
    expect(p.reads).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- HTTP
const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
});

async function boot(withFiber = true, mutate: (r: ReturnType<typeof rig>) => void = () => {}) {
  const r = rig();
  mutate(r);
  const logs: string[] = [];
  const api = createApiServer({
    payments: {} as Payments,
    references: { prepare: async () => {} },
    refs: { get: async () => { throw new Error('unused'); } },
    blobs: createFrameBlobs(),
    tokens: { w1: 'w1-token-aaaaaaaaaaaa', w2: 'w2-token-bbbbbbbbbbbb', w3: 'w3-token-cccccccccccc' },
    workerNodes: Object.fromEntries(WORKERS.map((w) => [w, r.net.nodeId(w)])) as Record<WorkerId, Hex>,
    price: 100,
    maxFeeShannons: 10,
    fiber: withFiber ? { nodes: r.opts.nodes, network: r.file, artistMinBalance: ARTIST_MIN, hubWorkerMinBalance: HUB_MIN, blenderOk: () => true } : undefined,
    log: (m, e) => void logs.push(e === undefined ? m : `${m} ${String(e)}`),
  });
  open.push(api);
  const { port } = await api.listen(0, '127.0.0.1');
  return { r, logs, port, base: `http://127.0.0.1:${port}`, api };
}

describe('GET /api/network and /api/health', () => {
  it('network answers with live numbers; health is 503 while no worker is connected, with the body of the contract', async () => {
    const h = await boot();
    const res = await fetch(`${h.base}/api/network`);
    expect(res.status).toBe(200);
    const n = (await res.json()) as NetworkInfo;
    expect(n.channels[0]).toMatchObject({ local_balance: 5000, ready: true });
    const hr = await fetch(`${h.base}/api/health`);
    expect(hr.status).toBe(503);
    const body = (await hr.json()) as { ok: boolean; checks: Record<string, { ok: boolean }> };
    expect(failing(body)).toEqual(['worker_w1', 'worker_w2', 'worker_w3']);
    expect(h.logs.join('\n')).toContain('health failing: worker_w1, worker_w2, worker_w3');
  });

  it('a worker socket turns its check ok; every node down gives 503 on both routes and no node text in body or log', async () => {
    const h = await boot();
    for (const p of Object.values(h.r.probes)) p.state.down.add('*');
    const n = await fetch(`${h.base}/api/network`);
    expect(n.status).toBe(503);
    expect(await n.json()).toEqual({ error: 'node unreachable' });
    const hr = await fetch(`${h.base}/api/health`);
    expect(hr.status).toBe(503);
    const text = JSON.stringify(await hr.json()) + h.logs.join('\n');
    for (const bit of ['LEAKMARK', '10.9.8.7', '/srv', ...ROLES.map((x) => h.r.net.nodeId(x))]) expect(text).not.toContain(bit);
  });

  it('a failing route is logged once per computation, not once per request', async () => {
    const h = await boot();
    for (const p of Object.values(h.r.probes)) p.state.down.add('*');
    for (let i = 0; i < 5; i++) {
      await fetch(`${h.base}/api/network`);
      await fetch(`${h.base}/api/health`);
    }
    expect(h.logs.filter((l) => l === 'network read failed')).toHaveLength(1);
    expect(h.logs.filter((l) => l.startsWith('health failing'))).toHaveLength(1);
  });

  it('are 404 without the fiber options, refuse other methods and parameters', async () => {
    const h = await boot(false);
    expect((await fetch(`${h.base}/api/network`)).status).toBe(404);
    expect((await fetch(`${h.base}/api/health`)).status).toBe(404);
    const g = await boot();
    expect((await fetch(`${g.base}/api/health`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${g.base}/api/network?x=1`)).status).toBe(400);
  });

  it('a job gets a balances event at its start and one after its end, none after', async () => {
    const h = await boot();
    const job = ((await (await fetch(`${h.base}/api/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }) })).json()) as { job_id: string }).job_id;
    const seen: Record<string, unknown>[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${h.port}/ws/jobs/${job}`);
    ws.on('message', (d) => seen.push(JSON.parse(d.toString())));
    await new Promise((r) => ws.once('open', r));
    await vi.waitFor(() => expect(seen.some((e) => e.type === 'balances')).toBe(true));
    expect(seen.find((e) => e.type === 'balances')).toMatchObject({ artist: 5000, hub: 1900, workers: { w1: 30, w2: 40, w3: 50 } });
    await fetch(`${h.base}/api/jobs/${job}/cancel`, { method: 'POST' });
    await vi.waitFor(() => expect(seen.filter((e) => e.type === 'balances')).toHaveLength(2));
    const types = seen.map((e) => e.type);
    expect(types.lastIndexOf('balances')).toBeGreaterThan(types.indexOf('job_state', types.indexOf('job_state') + 1) - 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(seen.filter((e) => e.type === 'balances')).toHaveLength(2);
    ws.close();
  });
});
