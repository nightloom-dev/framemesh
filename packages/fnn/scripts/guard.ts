// Safety guard of the live recorder: the recorder may only run against nodes that hold no coins.
// Refuse on any doubt: unknown mode, missing URL, unexpected answer, funded lock, a channel that is ready or funded.
import type { Fnn } from '../src/index.ts';
import { CHANNEL_MIN_FUNDING_SHANNONS, createRpc, isChannelReady } from '../src/index.ts';

export const NO_COINS_MODE = '--no-coins';
/** Minimum funding of an opener (fnn v0.10.1): below this a lock cannot pay for a channel. */
export const MIN_CHANNEL_SHANNONS = BigInt(CHANNEL_MIN_FUNDING_SHANNONS);

export interface LockScript { code_hash: string; hash_type: string; args: string }
export interface GuardNode { fnn: Fnn; lock: LockScript; chain_hash: string }
export interface GuardInput {
  mode: string | undefined;
  nodes: Record<string, GuardNode>;
  ckbRpcUrl: string | undefined;
  fetch?: typeof fetch;
  timeout_ms?: number;
}

/** Reads the funding lock and chain hash from a raw `node_info` answer; throws if they are not what we expect. */
export function readNode(nodeInfo: unknown): { lock: LockScript; chain_hash: string } {
  const o = nodeInfo as { default_funding_lock_script?: Partial<LockScript>; chain_hash?: unknown } | null;
  const l = o?.default_funding_lock_script;
  if (!l || typeof l.code_hash !== 'string' || typeof l.hash_type !== 'string' || typeof l.args !== 'string') {
    throw new Error('guard: node_info has no usable default_funding_lock_script');
  }
  if (typeof o?.chain_hash !== 'string') throw new Error('guard: node_info has no chain_hash');
  return { lock: { code_hash: l.code_hash, hash_type: l.hash_type, args: l.args }, chain_hash: o.chain_hash };
}

/** Layer-1 capacity (shannon) under a lock: one read-only `get_cells_capacity` call to the CKB indexer. */
export async function lockCapacity(rpc: ReturnType<typeof createRpc>, lock: LockScript): Promise<bigint> {
  const cap = ((await rpc('get_cells_capacity', { script: lock, script_type: 'lock' })) as { capacity?: unknown } | null)?.capacity;
  if (typeof cap !== 'string' || !/^0x[0-9a-f]+$/.test(cap)) throw new Error('guard: unexpected CKB indexer answer');
  return BigInt(cap);
}

/** Throws unless the recorder may run in no-coins mode. Any client error (timeout, HTTP, JSON-RPC) aborts too. */
export async function assertNoCoins(g: GuardInput): Promise<void> {
  if (g.mode !== NO_COINS_MODE) throw new Error(`guard: the first argument must be ${NO_COINS_MODE}`);
  if (!g.ckbRpcUrl) throw new Error('guard: CKB_RPC_URL is not set');
  const rpc = createRpc(g.ckbRpcUrl, { fetch: g.fetch, timeout_ms: g.timeout_ms });
  // The endpoint must be the nodes' chain: block 0 of the CKB RPC is the nodes' chain_hash.
  const genesis = await rpc('get_block_hash', '0x0');
  for (const [name, n] of Object.entries(g.nodes)) {
    if (typeof genesis !== 'string' || genesis.toLowerCase() !== n.chain_hash.toLowerCase()) {
      throw new Error(`guard: CKB_RPC_URL is not the chain of node ${name} (genesis differs from chain_hash)`);
    }
  }
  for (const [name, n] of Object.entries(g.nodes)) {
    const channels = await n.fnn.list_channels({ include_closed: true });
    if (channels.some((c) => isChannelReady(c) || c.channel_outpoint !== null)) {
      throw new Error(`guard: node ${name} has a ready or funded channel`);
    }
    const cap = await lockCapacity(rpc, n.lock);
    if (cap >= MIN_CHANNEL_SHANNONS) throw new Error(`guard: node ${name} lock holds ${cap} shannons (>= minimum channel amount)`);
  }
}
