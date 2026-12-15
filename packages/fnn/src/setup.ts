import { WORKER_IDS } from '@framemesh/protocol';
import type { Hex, NetworkInfo, NodeRole, Shannons } from '@framemesh/protocol';
import { CHANNEL_MIN_FUNDING_SHANNONS, isChannelReady } from './client.ts';
import { safeNodeText } from './errors.ts';
import { peerIdOf } from './peerid.ts';
import type { Channel, Fnn } from './types.ts';

// The channel topology of SPEC §3.3: Artist -> Hub -> W1, W2, W3. The logic of `scripts/setup-channels.ts`;
// it reads no environment (see `parseSetupEnv`) and starts nothing on import.

export class SetupError extends Error {}

/** Genesis block hash of the CKB test network (Pudge): the `chain_hash` of fnn nodes on it. Nothing here runs on another chain. */
export const PUDGE_CHAIN_HASH = '0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606';

const WORKERS = WORKER_IDS;
const ROLES: readonly NodeRole[] = ['artist', 'hub', ...WORKERS];
const PAIRS: readonly { from: NodeRole; to: NodeRole }[] = [
  { from: 'artist', to: 'hub' }, ...WORKERS.map((to) => ({ from: 'hub' as const, to })),
];
export const EXPLORER_TX_URL = 'https://pudge.explorer.nervos.org/transaction/{tx}';

export interface SetupConfig {
  nodes: Record<NodeRole, Fnn>;
  /** `ip:port` of the p2p listener, as the opener of the channel dials it: the Hub for Artist, W1..W3 for the Hub. */
  dial: Record<Exclude<NodeRole, 'artist'>, string>;
  funding: { artist_hub: Shannons; hub_worker: Shannons };
  /** `tlc_fee_proportional_millionths` of the Hub's own channels (Hub -> Wi): what the Hub takes for forwarding. */
  hub_fee_ppm: number;
  /** How long to wait for the channels to become ready. */
  timeout_ms: number;
  /** How long to wait until every dialled peer is listed by its dialler (`connect_peer` only queues the dial). */
  peer_timeout_ms: number;
  poll_ms?: number;
}

const pairName = (p: { from: NodeRole; to: NodeRole }): string => `${p.from} -> ${p.to}`;
const isPending = (c: Channel): boolean => !isChannelReady(c) && c.state !== 'Closed';
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function dialAddress(hostPort: string, nodeId: Hex, who: string): string {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(hostPort);
  if (!m) throw new SetupError(`p2p address of ${who} must be <ipv4>:<port>`); // the value is not echoed: it is a node's address
  return `/ip4/${m[1]}/tcp/${m[2]}/p2p/${peerIdOf(nodeId)}`;
}

/**
 * Builds the topology and returns the network description. Idempotent by the nodes' own state: a ready channel to
 * the peer is done, one still negotiating is waited for, closed records are ignored, otherwise it is opened.
 * Nothing is opened before every config check, every `node_info` and every needed `connect_peer` has passed.
 * `accept_channel` is never called: a live node accepts on its own from 100 CKB, which is also the minimum.
 */
export async function setupChannels(cfg: SetupConfig): Promise<NetworkInfo> {
  for (const [name, n] of Object.entries(cfg.funding)) {
    // The opener's reserve equals the minimum: at the minimum nothing is spendable.
    if (!Number.isSafeInteger(n) || n <= CHANNEL_MIN_FUNDING_SHANNONS) {
      throw new SetupError(
        `funding ${name} is ${n} shannons; it must exceed the node's minimum of ${CHANNEL_MIN_FUNDING_SHANNONS} (the reserve), the spendable balance is funding minus ${CHANNEL_MIN_FUNDING_SHANNONS}`,
      );
    }
  }
  if (!Number.isInteger(cfg.hub_fee_ppm) || cfg.hub_fee_ppm < 0) throw new SetupError('hub fee must be a non-negative integer');

  const id = {} as Record<NodeRole, Hex>;
  for (const r of ROLES) {
    const info = await cfg.nodes[r].node_info();
    // Before any dial or open: coins are only ever moved on the test network.
    if (info.chain_hash.toLowerCase() !== PUDGE_CHAIN_HASH) throw new SetupError(`node ${r} is not on the CKB test network (Pudge): nothing was dialled or opened`);
    id[r] = info.node_id;
  }
  const seen = new Map<Hex, NodeRole>();
  for (const r of ROLES) {
    const other = seen.get(id[r]);
    if (other) throw new SetupError(`${other} and ${r} are the same node (same node id): check the RPC addresses`);
    seen.set(id[r], r);
  }

  // Phase 1: look at every pair, dial the peers that need a new channel.
  const todo: typeof PAIRS[number][] = [];
  for (const p of PAIRS) {
    const opener = cfg.nodes[p.from];
    const known = await opener.list_channels({ node_id: id[p.to] });
    const done = known.find(isChannelReady);
    if (done && p.from === 'hub' && done.tlc_fee_proportional_millionths !== cfg.hub_fee_ppm) {
      throw new SetupError(
        `ready channel ${done.channel_id} (${pairName(p)}) has forwarding fee ${done.tlc_fee_proportional_millionths}, configured ${cfg.hub_fee_ppm}: fix it by hand (update_channel) or set HUB_FEE_PPM`,
      );
    }
    if (done || known.some(isPending)) continue;
    todo.push(p);
    const address = dialAddress(cfg.dial[p.to as keyof typeof cfg.dial], id[p.to], p.to);
    try {
      if (!(await opener.list_peers()).some((x) => x.node_id === id[p.to])) await opener.connect_peer({ address });
    } catch (e) {
      throw new SetupError(`cannot connect ${pairName(p)}: ${safeNodeText(e)}`);
    }
  }
  // `connect_peer` returns when the dial is queued, and a channel opened before the peer's Init arrives fails:
  // wait until every dialled peer is listed, and only then open the first channel.
  const peerDeadline = Date.now() + cfg.peer_timeout_ms;
  for (let waiting = [...todo]; waiting.length > 0;) {
    const listed = new Map<NodeRole, Hex[]>();
    for (const p of waiting) {
      if (!listed.has(p.from)) listed.set(p.from, (await cfg.nodes[p.from].list_peers()).map((x) => x.node_id));
    }
    waiting = waiting.filter((p) => !listed.get(p.from)!.includes(id[p.to]));
    if (waiting.length === 0) break;
    if (Date.now() >= peerDeadline) {
      throw new SetupError(`timeout after ${cfg.peer_timeout_ms} ms: peers not connected (nothing was opened): ${waiting.map(pairName).join(', ')}; check the p2p addresses`);
    }
    await sleep(cfg.poll_ms ?? 5000);
  }
  // Phase 2: one channel at a time, strictly: open, then wait until it is ready on BOTH sides, then the next.
  // Why: a node funds a channel from its (often single) cell, and an acceptor takes 100 CKB from its own; while a funding
  // transaction is unconfirmed the cell is spent in the pool and the change is not usable. A second open or accept at that
  // moment fails with `need more capacity`, and the channel disappears without a trace (live, 2026-12-14: hub as acceptor
  // while its own open was funding; and 2026-12-14 server install: three hub opens sent at once, two lost the cell).
  // Order = PAIRS: artist -> hub first. The acceptor's share (100 CKB) is the smallest and fixed, so the Hub takes it while its
  // cell is still whole; the Hub's own three opens (300 CKB each, the larger need) follow and each leaves the change for the next.
  // A rerun after a failure finishes the work: ready channels are skipped, negotiating ones are waited for (never opened
  // again), and only the missing ones are opened. Closed/aborted records are not counted.
  const ready = new Map<string, Channel>();
  for (const p of PAIRS) {
    const name = pairName(p);
    const opener = cfg.nodes[p.from], acceptor = cfg.nodes[p.to];
    // One snapshot for both questions: with two calls a channel that turns ready in between is seen by neither and gets a duplicate.
    const known = await opener.list_channels({ node_id: id[p.to] });
    const existing = known.find(isChannelReady);
    if (existing) { ready.set(name, existing); continue; }
    const negotiating = known.some(isPending);
    if (!negotiating) {
      // Another unfinished channel of either node (left by an earlier run) holds its cell as well: wait until it is settled.
      const busyUntil = Date.now() + cfg.timeout_ms;
      for (;;) {
        const busy = (await Promise.all([p.from, p.to].map(async (r) => ({ r, c: (await cfg.nodes[r].list_channels()).find(isPending) })))).find((x) => x.c);
        if (busy === undefined) break;
        if (Date.now() >= busyUntil) {
          const id = busy.c!.channel_id; // printed short: enough to find it in list_channels, never the whole identifier
          throw new SetupError(
            `timeout after ${cfg.timeout_ms} ms: node ${busy.r} still has channel ${id.slice(0, 8)}…${id.slice(-4)} (${busy.c!.state}) unfinished, so ${name} was not opened (its funding cell is busy); wait for it, or if it is stuck abandon it on that node (RPC abandon_channel), then run the setup again`,
          );
        }
        await sleep(cfg.poll_ms ?? 5000);
      }
      const fee = p.from === 'hub' ? cfg.hub_fee_ppm : undefined;
      const req = {
        node_id: id[p.to], funding_amount: p.from === 'hub' ? cfg.funding.hub_worker : cfg.funding.artist_hub,
        ...(fee === undefined ? {} : { tlc_fee_proportional_millionths: fee }),
      };
      try {
        try {
          await opener.open_channel(req);
        } catch (e) {
          // A peer is listed when its session opens, before its Init: `feature not found` for a moment. One more try.
          if (!(e instanceof Error && /feature not found/i.test(e.message))) throw e;
          await sleep(cfg.poll_ms ?? 5000);
          await opener.open_channel(req);
        }
      } catch (e) {
        throw new SetupError(`cannot open ${name}: ${safeNodeText(e)}`);
      }
    }
    // Wait for ready on both sides (the opener's ChannelReady means the funding transaction is confirmed: the change is back).
    const deadline = Date.now() + cfg.timeout_ms;
    for (;;) {
      const mine = await opener.list_channels({ node_id: id[p.to] });
      const done = mine.find(isChannelReady);
      const theirs = done && (await acceptor.list_channels({ node_id: id[p.from] })).some(isChannelReady);
      if (done && theirs) { ready.set(name, done); break; }
      if (!done && !mine.some(isPending)) {
        throw new SetupError(`channel ${name} is gone before it was ready (open failed, usually: the node's funding cell was busy). Nothing is lost: run the setup again, it opens only what is missing`);
      }
      if (Date.now() >= deadline) {
        throw new SetupError(
          `timeout after ${cfg.timeout_ms} ms: channel ${name} not ready on both sides. A channel the peer never accepted stays negotiating for about a day: abandon it on the opener (abandon_channel), then run again`,
        );
      }
      await sleep(cfg.poll_ms ?? 5000);
    }
  }

  const net: NetworkInfo = {
    nodes: ROLES.map((role) => ({ role, node_id: id[role] })),
    channels: PAIRS.map((p) => {
      const c = ready.get(pairName(p))!;
      return {
        channel_id: c.channel_id, from: p.from, to: p.to, funding_tx: c.funding_tx!,
        capacity: c.local_balance + c.remote_balance + c.offered_tlc_balance + c.received_tlc_balance,
        local_balance: c.local_balance, remote_balance: c.remote_balance,
        fee_ppm: c.tlc_fee_proportional_millionths, ready: true,
      };
    }),
    hub_peers: (await cfg.nodes.hub.list_peers()).map((x) => x.node_id),
    explorer_tx_url: EXPLORER_TX_URL,
  };
  assertNetworkInfo(net);
  return net;
}

/** Checks a value against the contract's `NetworkInfo` (SPEC §3.3, `scripts/verify-e2e.ts` AC-7); throws `SetupError`. */
export function assertNetworkInfo(n: NetworkInfo): void {
  const bad = (what: string): never => { throw new SetupError(`network.json: ${what}`); };
  const hex = (v: unknown, bytes?: number) => typeof v === 'string' && new RegExp(`^0x[0-9a-f]${bytes ? `{${bytes * 2}}` : '+'}$`).test(v);
  const num = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  if (n.nodes.map((x) => x.role).join() !== ROLES.join()) bad('nodes must be artist, hub, w1, w2, w3');
  for (const x of n.nodes) if (!hex(x.node_id, 33)) bad(`node_id of ${x.role}`);
  if (n.channels.length !== PAIRS.length) bad('four channels expected');
  if (new Set(n.nodes.map((x) => x.node_id)).size !== n.nodes.length) bad('node_id repeated');
  if (new Set(n.channels.map((x) => x.channel_id)).size !== n.channels.length) bad('channel_id repeated');
  n.channels.forEach((c, i) => {
    const p = PAIRS[i]!;
    if (c.from !== p.from || c.to !== p.to) bad(`channel ${i} must be ${pairName(p)}`);
    if (!hex(c.channel_id, 32) || !hex(c.funding_tx, 32)) bad(`channel ${pairName(p)}: ids must be 32-byte hex`);
    if (![c.capacity, c.local_balance, c.remote_balance, c.fee_ppm].every(num) || c.ready !== true) bad(`channel ${pairName(p)}: numbers or ready`);
  });
  if (!Array.isArray(n.hub_peers) || !n.hub_peers.every((x) => hex(x))) bad('hub_peers must be hex ids');
  if (!n.explorer_tx_url.includes('{tx}')) bad('explorer_tx_url needs {tx}');
}

const DIAL_DEFAULTS = { hub: '10.77.10.3:8228', w1: '10.77.11.3:8228', w2: '10.77.12.3:8228', w3: '10.77.13.3:8228' } as const;

/**
 * The environment readers of the node scripts (setup-channels, rebalance): `text` and `int` collect every missing or bad
 * variable in `problems`, so the caller names them all at once; `urls` are the five `FNN_<ROLE>_RPC`, read first.
 */
export function readEnv(env: Record<string, string | undefined>) {
  const problems: string[] = [];
  const text = (name: string, def?: string): string => {
    const v = env[name]?.trim();
    if (v) return v;
    if (def === undefined) problems.push(`${name} is missing`);
    return def ?? '';
  };
  const int = (name: string, def?: number): number => {
    const raw = text(name, def === undefined ? undefined : String(def));
    const n = Number(raw);
    if (raw && !(/^\d+$/.test(raw) && Number.isSafeInteger(n))) problems.push(`${name} must be a decimal integer`);
    return n;
  };
  const urls = Object.fromEntries(ROLES.map((r) => [r, text(`FNN_${r.toUpperCase()}_RPC`)])) as Record<NodeRole, string>;
  return { problems, text, int, urls };
}

/** Reads the setup's configuration from an environment-like object; every missing or bad variable is named at once. */
export function parseSetupEnv(env: Record<string, string | undefined>): { urls: Record<NodeRole, string>; config: Omit<SetupConfig, 'nodes'> } {
  const { problems, text, int, urls } = readEnv(env);
  const dial = Object.fromEntries(
    (Object.keys(DIAL_DEFAULTS) as (keyof typeof DIAL_DEFAULTS)[]).map((r) => [r, text(`FNN_${r.toUpperCase()}_P2P`, DIAL_DEFAULTS[r])]),
  ) as SetupConfig['dial'];
  const config = {
    dial,
    funding: { artist_hub: int('CHANNEL_ARTIST_HUB_SHANNONS'), hub_worker: int('CHANNEL_HUB_WORKER_SHANNONS') },
    hub_fee_ppm: int('HUB_FEE_PPM', 50_000),
    timeout_ms: int('CHANNEL_READY_TIMEOUT_MS', 900_000),
    peer_timeout_ms: int('PEER_READY_TIMEOUT_MS', 60_000),
  };
  if (problems.length) throw new SetupError(`bad environment: ${problems.join('; ')}`);
  return { urls, config };
}
