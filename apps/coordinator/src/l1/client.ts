// The L1 port: the few CKB calls the coordinator and scripts/register-workers.ts use, behind our own interface.
// Only ccc-client.ts imports @ckb-ccc/ccc; unit tests run against fake-l1.ts. Rules and measurements: docs/modules/coordinator-l1*.md.
import { PUDGE_CHAIN_HASH } from '@framemesh/fnn';
import type { Hex } from '@framemesh/protocol';

/** Genesis block hash of CKB Pudge (testnet), the same constant the Fiber setup checks. The address prefix is a constant of the client, so it proves nothing. */
export const PUDGE_GENESIS_HASH: string = PUDGE_CHAIN_HASH;
/** The public Pudge RPC endpoint (HTTP: the default WebSocket transport of ccc keeps the process alive). */
export const DEFAULT_CKB_RPC_URL = 'https://testnet.ckb.dev/';
/**
 * Fee rate of every transaction we build, shannons per 1000 bytes (the network minimum). Without an explicit rate ccc
 * asks the node (20000 at the time of the probe) and a second anchor sent after a restart would replace the first by RBF.
 */
export const FEE_RATE = 1000n;
export const SHANNONS_PER_CKB = 100_000_000n;

/** `undefined` from `txStatus` = the node does not know the hash: never seen, dropped or rejected (ccc cannot tell which). */
export type TxStatus = 'pending' | 'committed';

export interface TxPlan {
  /** known before sending: the transaction is built, completed and signed (witnesses are not part of the hash) */
  hash: Hex;
  /** sends the very same transaction; resolves with the hash the node returned */
  send(): Promise<Hex>;
}

export interface L1Cell {
  /** cell data as UTF-8 text (both our cells hold JSON) */
  data: string;
  capacityShannons: bigint;
}

export interface L1Client {
  /** hash of block 0 (read-only, never needs a key) */
  genesisHash(): Promise<string | undefined>;
  /** status by the node's own answer, bypassing the sending client's cache; `undefined` = unknown to the node */
  txStatus(hash: Hex): Promise<TxStatus | undefined>;
  /** forgets what the client remembers of its own sent transactions (call after a transaction was declared dropped) */
  resetCache(): Promise<void>;

  /** the Reputation Cell by Type ID (live, committed cells only for a fresh client) */
  readReputation(typeId: Hex): Promise<L1Cell | undefined>;
  /** Type ID cells under the coordinator's lock (to find our cell again when the saved id is gone) */
  findReputationUnderLock(): Promise<Array<L1Cell & { typeId: Hex }>>;
  /** a new Reputation Cell under the coordinator's lock; its Type ID is known before sending */
  planCreateReputation(data: string): Promise<TxPlan & { typeId: Hex }>;
  /** consumes the cell with this Type ID and creates it again with new data; the coordinator's key pays any growth */
  planUpdateReputation(typeId: Hex, data: string): Promise<TxPlan>;

  /** live cells under the worker's lock that carry data and no type script (Fiber's own empty cells sit there too) */
  findStakeCells(address: string): Promise<L1Cell[]>;
  /** a Stake Cell under the worker's lock; any payer works, the owner's signature is not needed to create it */
  planStake(address: string, data: string, capacityShannons: bigint): Promise<TxPlan>;
}

/**
 * A client on another chain must fail every path that reads a key or builds a transaction, before the key is read.
 * The check runs once per success; a failure is not cached.
 */
export function guardNetwork(inner: L1Client, expected: string = PUDGE_GENESIS_HASH): L1Client {
  let ok = false;
  const check = async () => {
    if (ok) return;
    if ((await inner.genesisHash()) !== expected) throw new Error('refusing to use L1: the node is not on CKB Pudge (genesis hash differs)');
    ok = true;
  };
  const g = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => (await check(), f(...a));
  return {
    genesisHash: () => inner.genesisHash(),
    resetCache: () => inner.resetCache(),
    txStatus: g((h: Hex) => inner.txStatus(h)),
    readReputation: g((id: Hex) => inner.readReputation(id)),
    findReputationUnderLock: g(() => inner.findReputationUnderLock()),
    planCreateReputation: g((d: string) => inner.planCreateReputation(d)),
    planUpdateReputation: g((id: Hex, d: string) => inner.planUpdateReputation(id, d)),
    findStakeCells: g((a: string) => inner.findStakeCells(a)),
    planStake: g((a: string, d: string, c: bigint) => inner.planStake(a, d, c)),
  };
}

export interface WatchOptions {
  pollIntervalMs: number;
  /** a hash the node does not know for longer than this is dropped; also the longest we tolerate a node that does not answer */
  pollLimitMs: number;
  sleep(ms: number): Promise<void>;
  now(): number;
  log?(msg: string): void;
}

/**
 * Waits for `committed`. Unknown (`undefined`) for longer than the limit = dropped: the caller clears the client cache
 * and rebuilds. Never waits on ccc's own `waitTransaction`, which spins until a timeout on a dropped hash.
 */
export async function watchTx(l1: L1Client, hash: Hex, o: WatchOptions): Promise<'committed' | 'dropped'> {
  let unknownSince: number | undefined;
  let blindSince: number | undefined;
  for (;;) {
    let st: TxStatus | undefined;
    try {
      st = await l1.txStatus(hash);
      blindSince = undefined;
    } catch (err) {
      blindSince ??= o.now();
      if (o.now() - blindSince > o.pollLimitMs) throw new Error('the L1 node does not answer', { cause: err });
      o.log?.(`L1 status poll failed: ${err instanceof Error ? err.message : 'error'}`);
      await o.sleep(o.pollIntervalMs);
      continue;
    }
    if (st === 'committed') return 'committed';
    if (st === 'pending') unknownSince = undefined;
    else {
      unknownSince ??= o.now();
      if (o.now() - unknownSince > o.pollLimitMs) return 'dropped';
    }
    await o.sleep(o.pollIntervalMs);
  }
}
