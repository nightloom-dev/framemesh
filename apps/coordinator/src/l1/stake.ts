// Worker Stake Cells (SPEC 7.1), made by scripts/register-workers.ts. Run again, it creates nothing that exists.
import type { Hex, WorkerId } from '@framemesh/protocol';
import { SHANNONS_PER_CKB, watchTx } from './client.ts';
import type { L1Client, WatchOptions } from './client.ts';
import { readState, withRunLock, writeState } from './state-file.ts';

export const MAX_HW_PROFILE_CHARS = 128;

export interface StakeWorker {
  worker: WorkerId;
  /** the worker's CKB address (public): its lock becomes the lock of the Stake Cell */
  address: string;
  fnn_node_id: Hex;
  hw_profile: string;
}
export interface StakeOptions extends WatchOptions {
  l1: L1Client;
  workers: StakeWorker[];
  stakeShannons: bigint;
  /** absolute path of the state file: the hash of a creation in flight, kept until it is committed */
  stateFile: string;
}
export type StakeOutcome = { worker: WorkerId; outcome: 'exists' | 'created'; tx_hash?: Hex };

interface StakeState {
  v: 1;
  pending: Partial<Record<WorkerId, Hex>>;
}

/** data of the cell, JSON in UTF-8 (SPEC 7.1) */
export const stakeData = (w: Pick<StakeWorker, 'fnn_node_id' | 'hw_profile'>) => JSON.stringify({ fnn_node_id: w.fnn_node_id, hw_profile: w.hw_profile });

/** the minimum capacity of a cell without a type script: 61 CKB plus its data bytes */
export const minStakeShannons = (data: string) => (61n + BigInt(Buffer.byteLength(data))) * SHANNONS_PER_CKB;

/** Anyone can create a cell under a worker's lock, so the check wants the data of this node and the whole stake in the capacity. */
function isStake(data: string, capacity: bigint, w: StakeWorker, stake: bigint): boolean {
  if (capacity < stake) return false;
  try {
    return (JSON.parse(data) as { fnn_node_id?: unknown }).fnn_node_id === w.fnn_node_id;
  } catch {
    return false;
  }
}

export function registerWorkers(o: StakeOptions): Promise<StakeOutcome[]> {
  return withRunLock(o.stateFile, async () => {
    const state: StakeState = readState<StakeState>(o.stateFile) ?? { v: 1, pending: {} };
    const out: StakeOutcome[] = [];
    for (const w of o.workers) {
      const data = stakeData(w);
      if (w.hw_profile.length > MAX_HW_PROFILE_CHARS) throw new Error(`hw_profile of ${w.worker} is longer than ${MAX_HW_PROFILE_CHARS} characters`);
      if (o.stakeShannons < minStakeShannons(data)) throw new Error('the stake is below the minimum capacity of the cell');
      // a creation of an earlier run: wait for its end before looking, the indexer does not show a pending cell
      const earlier = state.pending[w.worker];
      if (earlier) {
        if ((await watchTx(o.l1, earlier, o)) === 'dropped') await o.l1.resetCache();
        delete state.pending[w.worker];
        writeState(o.stateFile, state);
      }
      if ((await o.l1.findStakeCells(w.address)).some((c) => isStake(c.data, c.capacityShannons, w, o.stakeShannons))) {
        out.push({ worker: w.worker, outcome: 'exists' });
        continue;
      }
      const plan = await o.l1.planStake(w.address, data, o.stakeShannons);
      state.pending[w.worker] = plan.hash;
      writeState(o.stateFile, state); // before the send
      try {
        await plan.send();
      } catch (err) {
        o.log?.(`sending the stake of ${w.worker} failed: ${err instanceof Error ? err.message : 'error'}`);
      }
      // a failed send that left the transaction in the pool still commits; one the node never saw ends as dropped
      if ((await watchTx(o.l1, plan.hash, o)) === 'dropped') {
        await o.l1.resetCache();
        delete state.pending[w.worker];
        writeState(o.stateFile, state);
        throw new Error(`the stake transaction of ${w.worker} was dropped; run the script again`);
      }
      delete state.pending[w.worker];
      writeState(o.stateFile, state);
      out.push({ worker: w.worker, outcome: 'created', tx_hash: plan.hash });
    }
    return out;
  });
}
