// A fake CKB for unit tests: an in-memory chain behind the L1Client port, with the behaviours the ccc probe found.
// Never imported by production code (INV-9).
import type { Hex } from '@framemesh/protocol';
import { PUDGE_GENESIS_HASH } from './client.ts';
import type { L1Cell, L1Client, TxPlan, TxStatus } from './client.ts';

interface Tx {
  kind: 'create' | 'update' | 'stake';
  /** `hidden` = the node does not know it (never reached the pool, or was dropped from it) */
  state: 'pending' | 'committed' | 'hidden';
  polls: number;
  apply(): void;
}

export interface FakeL1Options {
  genesis?: string;
  /** a pending transaction commits at this status poll (default 2) */
  commitAtPoll?: number;
}

export function createFakeL1(opts: FakeL1Options = {}) {
  const txs = new Map<Hex, Tx>();
  let counter = 0;
  /** the Reputation Cells on chain (under the coordinator lock) */
  const reputation = new Map<Hex, string>();
  /** what the sending client remembers of its own sent outputs: visible until `resetCache` */
  const cache = new Map<Hex, string>();
  /** bumped by every committed reputation transaction: a plan built on an older state cannot be accepted */
  let version = 0;
  const stakes: Array<{ address: string; data: string; capacity: bigint }> = [];

  const f = {
    /** every call that built or sent something, in order */
    events: [] as string[],
    /** transactions accepted by the node, in order */
    sent: [] as Array<{ hash: Hex; kind: Tx['kind'] }>,
    keyReads: 0,
    resets: 0,
    /** the next N sends throw and the node never sees the transaction */
    failNextSends: 0,
    /** the next N sends are accepted by the node and then throw (a timeout after the node took the transaction) */
    acceptThenThrow: 0,
    /** the next N status polls throw (the node does not answer) */
    failPolls: 0,
    /** the next N accepted transactions are hidden from `txStatus` and stay uncommitted until `commit` */
    hideNext: 0,
    /** called by `resetCache`: a test commits a late transaction here */
    onReset: undefined as (() => void) | undefined,
    /** the node commits the transaction (a late commit, or what a poll does by itself) */
    commit(hash: Hex) {
      const tx = txs.get(hash);
      if (!tx || tx.state === 'committed') return;
      tx.state = 'committed';
      tx.apply();
      f.events.push(`committed:${tx.kind}`);
    },
    chain: (typeId: Hex) => reputation.get(typeId),
    putReputation(typeId: Hex, data: string) {
      reputation.set(typeId, data);
    },
    putStake(address: string, data: string, capacity: bigint) {
      stakes.push({ address, data, capacity });
    },
    stakeCells: (address: string) => stakes.filter((s) => s.address === address),
    reputationCount: () => reputation.size,
  };

  const hashOf = () => `0x${(++counter).toString(16).padStart(64, '0')}` as Hex;
  const register = (kind: Tx['kind'], apply: () => void, plan: { hash: Hex; accept?: () => void }): TxPlan => ({
    hash: plan.hash,
    async send() {
      if (f.failNextSends > 0) {
        f.failNextSends--;
        throw new Error('Client request error PoolRejected: fake');
      }
      plan.accept?.();
      const hidden = f.hideNext > 0;
      if (hidden) f.hideNext--;
      txs.set(plan.hash, { kind, state: hidden ? 'hidden' : 'pending', polls: 0, apply });
      f.sent.push({ hash: plan.hash, kind });
      f.events.push(`sent:${kind}`);
      if (f.acceptThenThrow > 0) {
        f.acceptThenThrow--;
        throw new Error('timeout after the node took the transaction');
      }
      return plan.hash;
    },
  });
  const pendingUpdate = () => [...txs.values()].some((t) => t.kind !== 'stake' && t.state === 'pending');

  const l1: L1Client = {
    async genesisHash() {
      return opts.genesis ?? PUDGE_GENESIS_HASH;
    },
    async txStatus(hash): Promise<TxStatus | undefined> {
      if (f.failPolls > 0) {
        f.failPolls--;
        throw new Error('node does not answer');
      }
      const tx = txs.get(hash);
      if (!tx || tx.state === 'hidden') return undefined;
      if (tx.state === 'pending' && ++tx.polls >= (opts.commitAtPoll ?? 2)) f.commit(hash);
      return tx.state as TxStatus;
    },
    async resetCache() {
      f.resets++;
      cache.clear();
      f.onReset?.();
    },
    async readReputation(typeId): Promise<L1Cell | undefined> {
      const data = cache.get(typeId) ?? reputation.get(typeId);
      return data === undefined ? undefined : { data, capacityShannons: 0n };
    },
    async findReputationUnderLock() {
      return [...reputation].map(([typeId, data]) => ({ typeId, data, capacityShannons: 0n }));
    },
    async planCreateReputation(data) {
      f.keyReads++;
      f.events.push('plan:create');
      const typeId = hashOf();
      const hash = hashOf();
      const plan = register('create', () => (reputation.set(typeId, data), version++), { hash, accept: () => cache.set(typeId, data) });
      return { ...plan, typeId };
    },
    async planUpdateReputation(typeId, data) {
      f.keyReads++;
      f.events.push('plan:update');
      if (pendingUpdate()) throw new Error('Client request error PoolRejectedRBF: fake (planned on a pending transaction)');
      const built = version;
      const hash = hashOf();
      return register(
        'update',
        () => (reputation.set(typeId, data), version++),
        {
          hash,
          accept() {
            if (built !== version) throw new Error('Client request error PoolRejectedDuplicatedOrDoubleSpend: fake');
            cache.set(typeId, data);
          },
        },
      );
    },
    async findStakeCells(address) {
      return f.stakeCells(address).map((s) => ({ data: s.data, capacityShannons: s.capacity }));
    },
    async planStake(address, data, capacity) {
      f.keyReads++;
      f.events.push('plan:stake');
      return register('stake', () => void stakes.push({ address, data, capacity }), { hash: hashOf() });
    },
  };
  return Object.assign(f, { l1 });
}
export type FakeL1 = ReturnType<typeof createFakeL1>;

/** a fake clock whose `sleep` moves time forward (no real waiting), for WatchOptions */
export function createFakeClock(start = 0) {
  let t = start;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms) };
}
