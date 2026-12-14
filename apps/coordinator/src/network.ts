// Live reads of the five Fiber nodes for GET /api/network and GET /api/health (docs/modules/coordinator-network.md).
// The network file is a setup-time snapshot: only roles, node ids, channel ids, funding and fees come from it.
import { accessSync, constants, statSync } from 'node:fs';
import { isChannelReady } from '@framemesh/fnn';
import type { Channel, Fnn } from '@framemesh/fnn';
import { WORKER_IDS } from '@framemesh/protocol';
import type { HealthCheck, HealthResponse, NetworkChannel, NetworkInfo, NodeRole, Shannons, WorkerId } from '@framemesh/protocol';

export const CACHE_MS = 2000;
export const HEALTH_CACHE_MS = 5000;
export const NODE_TIMEOUT_MS = 3000;

const WORKERS = WORKER_IDS;
const ROLES: readonly NodeRole[] = ['artist', 'hub', ...WORKERS];

/** a node needed for the answer did not answer */
export class NodeUnreachableError extends Error {
  override name = 'NodeUnreachableError';
  constructor() {
    super('node unreachable');
  }
}

export interface NetworkReaderOptions {
  nodes: Record<NodeRole, Fnn>;
  network: NetworkInfo;
  clock: { now(): number };
  artistMinBalance: Shannons;
  hubWorkerMinBalance: Shannons;
  /** is the worker's socket connected to the coordinator */
  workerConnected(w: WorkerId): boolean;
  /** the Blender binary exists and is executable; starts nothing */
  blenderOk(): boolean;
  /** a failing answer is logged here once per computation, with fixed text */
  log?(msg: string): void;
}

export interface NetworkReader {
  network(): Promise<NetworkInfo>;
  health(): Promise<HealthResponse>;
  /**
   * Local balances for the `balances` event, not cached. ONE `list_channels` on the hub gives a consistent picture of
   * all four channels: the peer's side is the hub's `remote_balance`. Throws when a channel is missing or not ready.
   */
  balances(): Promise<{ artist: Shannons; hub: Shannons; workers: Record<WorkerId, Shannons> }>;
}

/** true for an existing regular file with the execute bit */
export function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * One computation at a time, shared by concurrent callers; the outcome, a failure too, is reused for `ttl` ms so that
 * requests cannot turn into node calls at request rate while a node is down.
 */
function cached<T>(clock: { now(): number }, ttl: number, compute: () => Promise<T>): () => Promise<T> {
  let kept: { at: number; ok: boolean; v: unknown } | undefined;
  let inflight: Promise<T> | undefined;
  return () => {
    if (kept && clock.now() - kept.at < ttl) return kept.ok ? Promise.resolve(kept.v as T) : Promise.reject(kept.v);
    inflight ??= compute()
      .then(
        (v) => (kept = { at: clock.now(), ok: true, v }).v as T,
        (e: unknown) => {
          kept = { at: clock.now(), ok: false, v: e };
          throw e;
        },
      )
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };
}

/** `undefined` on any failure: nothing of the node's error text is kept */
const attempt = <T>(p: Promise<T>): Promise<T | undefined> => p.then((v) => v, () => undefined);

export function createNetworkReader(o: NetworkReaderOptions): NetworkReader {
  const { nodes, network: file } = o;
  const openers = [...new Set(file.channels.map((c) => c.from))];

  /** list_channels of each opener that has a channel in the file; undefined = the node did not answer */
  const listOpeners = async () => {
    const lists = await Promise.all(openers.map((r) => attempt(nodes[r].list_channels())));
    return new Map(openers.map((r, i) => [r, lists[i]] as const));
  };
  const find = (lists: Map<NodeRole, Channel[] | undefined>, c: { from: NodeRole; channel_id: string }) =>
    lists.get(c.from)?.find((x) => x.channel_id === c.channel_id);

  const network = cached(o.clock, CACHE_MS, async (): Promise<NetworkInfo> => {
    const [lists, peers] = await Promise.all([listOpeners(), attempt(nodes.hub.list_peers())]);
    if (!peers || [...lists.values()].some((l) => !l)) {
      o.log?.('network read failed');
      throw new NodeUnreachableError();
    }
    const channels: NetworkChannel[] = file.channels.map((c) => {
      const live = find(lists, c);
      return {
        channel_id: c.channel_id, from: c.from, to: c.to, funding_tx: c.funding_tx,
        // the fee can be changed later (update_channel): live when the node lists the channel, the file's only otherwise
        fee_ppm: live?.tlc_fee_proportional_millionths ?? c.fee_ppm,
        // a channel the node does not list has no live numbers: zeros, never the file's snapshot
        capacity: live ? live.local_balance + live.remote_balance + live.offered_tlc_balance + live.received_tlc_balance : 0,
        local_balance: live?.local_balance ?? 0,
        remote_balance: live?.remote_balance ?? 0,
        ready: live ? isChannelReady(live) : false,
      };
    });
    return {
      nodes: file.nodes.map((n) => ({ role: n.role, node_id: n.node_id })),
      channels,
      hub_peers: peers.map((p) => p.node_id),
      explorer_tx_url: file.explorer_tx_url,
      // the stand marks a fake network in its file; real nodes leave the field out
      ...(file.simulated === undefined ? {} : { simulated: file.simulated }),
    };
  });

  const health = cached(o.clock, HEALTH_CACHE_MS, async (): Promise<HealthResponse> => {
    const [infos, lists] = await Promise.all([Promise.all(ROLES.map((r) => attempt(nodes[r].node_info()))), listOpeners()]);
    const checks: Record<string, HealthCheck> = {};
    const check = (name: string, ok: boolean, detail: string) => {
      checks[name] = ok ? { ok } : { ok, detail };
    };
    ROLES.forEach((r, i) => check(`node_${r}`, infos[i] !== undefined, 'node did not answer'));
    for (const c of file.channels) {
      const pair = `${c.from}_${c.to}`;
      const live = find(lists, c);
      const detail = !lists.get(c.from) ? 'node did not answer' : !live ? 'channel not found on the node' : 'channel is not ready';
      check(`channel_${pair}`, live !== undefined && isChannelReady(live), detail);
      const min = c.from === 'artist' ? o.artistMinBalance : o.hubWorkerMinBalance;
      const judged = live !== undefined && isChannelReady(live);
      check(`balance_${pair}`, judged && live.local_balance >= min, judged ? 'balance below the minimum' : 'unknown');
    }
    for (const w of WORKERS) check(`worker_${w}`, o.workerConnected(w), 'worker is not connected');
    check('blender', o.blenderOk(), 'blender binary is missing or not executable');
    const failed = Object.entries(checks).filter(([, c]) => !c.ok).map(([n]) => n);
    if (failed.length) o.log?.(`health failing: ${failed.join(', ')}`);
    return { ok: failed.length === 0, checks };
  });

  async function balances() {
    const list = (await nodes.hub.list_channels()).filter(isChannelReady);
    const own = (peer: NodeRole) => {
      const c = file.channels.find((x) => (x.from === 'artist' ? x.from : x.to) === peer);
      return list.find((x) => x.channel_id === c?.channel_id) ?? fail();
    };
    const fail = (): never => {
      throw new NodeUnreachableError();
    };
    return {
      artist: own('artist').remote_balance,
      hub: list.reduce((n, c) => n + c.local_balance, 0),
      workers: Object.fromEntries(WORKERS.map((w) => [w, own(w).remote_balance])) as Record<WorkerId, Shannons>,
    };
  }

  return { network, health, balances };
}
