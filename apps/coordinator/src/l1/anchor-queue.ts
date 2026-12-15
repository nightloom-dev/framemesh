// Anchor queue: one Reputation Cell, one transaction in flight, rules from the ccc probe (docs/modules/coordinator-l1.md).
import type { AnchorInfo, Hex, JobEvent } from '@framemesh/protocol';
import { watchTx } from './client.ts';
import type { L1Client, WatchOptions } from './client.ts';
import { applyJob, buildAnchorJob, emptyReputation, encodeReputation, parseReputation } from './reputation.ts';
import type { AnchorJob } from './reputation.ts';
import { readState, writeState } from './state-file.ts';

/** builds of one anchor (and of the first cell) before giving up; each one follows a send failure or a dropped transaction */
export const MAX_ATTEMPTS = 3;

interface Entry {
  /** `dropped` = the node forgot every transaction of this job and no receipt of it is on chain: it may be anchored again */
  status: 'pending' | 'committed' | 'dropped';
  /** the live transaction: the last one built, or the committed one */
  hash: Hex;
  /** every hash built for this job, saved before its send; any of them may be the one that commits late */
  hashes: Hex[];
}
interface State {
  v: 1;
  type_id?: Hex;
  /** hash of the transaction creating the cell, from its saving until it is committed */
  creating?: Hex;
  /** job id of the entry sent last: the next anchor is built only after this one is committed */
  last?: string;
  jobs: Record<string, Entry>;
}

export interface AnchorQueueOptions extends WatchOptions {
  l1: L1Client;
  /** absolute path of the state file (hash of the last send, Type ID, hashes per job); the directory must be writable */
  stateFile: string;
}

export interface AnchorQueue {
  /**
   * The transaction hash of the job's anchor. Resolves once the transaction is sent (the first anchor of a job also waits for
   * the cell's creation and for the anchor before it). Asked again, answers with the earlier hash.
   */
  anchor(job_id: string, history: JobEvent[]): Promise<Hex>;
  status(job_id: string): AnchorInfo | undefined;
  /** after a restart: follow the transaction that was in flight, so `status` becomes `committed` without a new anchor */
  resume(): void;
}

export function createAnchorQueue(o: AnchorQueueOptions): AnchorQueue {
  const state: State = readState<State>(o.stateFile) ?? { v: 1, jobs: {} };
  const inflight = new Map<string, Promise<Hex>>();
  let tail: Promise<unknown> = Promise.resolve();
  const log = (m: string) => o.log?.(m);
  // no pruning: a forgotten job would be counted again by a repeated anchor (about 150 bytes per job)
  const save = () => writeState(o.stateFile, state);
  const failed = (err: unknown) => (err instanceof Error ? err.message : 'error');

  /** the Reputation Cell's Type ID: the saved one, else a cell under our lock, else a new cell (committed before it returns) */
  async function ensureTypeId(): Promise<Hex> {
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      if (state.creating) {
        if ((await watchTx(o.l1, state.creating, o)) === 'committed') {
          log('reputation cell created');
          state.creating = undefined;
          save();
        } else {
          log('reputation cell creation was dropped');
          state.creating = state.type_id = undefined;
          save();
          await o.l1.resetCache();
        }
      }
      if (state.type_id) return state.type_id;
      const found = await o.l1.findReputationUnderLock();
      if (found.length > 1) throw new Error('several Type ID cells under the coordinator lock: set the id in the state file by hand');
      if (found.length === 1) {
        state.type_id = found[0]!.typeId;
        save();
        return state.type_id;
      }
      const plan = await o.l1.planCreateReputation(encodeReputation(emptyReputation()));
      state.type_id = plan.typeId;
      state.creating = plan.hash;
      save(); // id and hash are on disk before the send: a crash after it must not create a second cell
      try {
        await plan.send();
      } catch (err) {
        log(`sending the cell creation failed: ${failed(err)}`);
        if ((await watchTx(o.l1, plan.hash, o)) === 'dropped') {
          state.creating = state.type_id = undefined;
          save();
          await o.l1.resetCache();
        }
      }
    }
    throw new Error('the reputation cell could not be created');
  }

  /** the previous send must be committed before the next anchor is built */
  async function settleLast(): Promise<void> {
    const e = state.last ? state.jobs[state.last] : undefined;
    if (e?.status !== 'pending') return;
    if ((await watchTx(o.l1, e.hash, o)) === 'committed') e.status = 'committed';
    else {
      log(`transaction of job ${state.last} was dropped`);
      e.status = 'dropped';
      await o.l1.resetCache();
    }
    save();
  }

  async function committedOf(hashes: Hex[]): Promise<Hex | undefined> {
    for (const h of hashes) if ((await o.l1.txStatus(h)) === 'committed') return h; // an unreachable node is an error, not "no"
    return undefined;
  }

  async function run(job: AnchorJob, onSent: (h: Hex) => void): Promise<void> {
    const typeId = await ensureTypeId();
    await settleLast();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      // one of this job's own transactions may have committed (late, or while we were down): the job is in the cell then, whatever
      // the last receipt says. Only the recorded hashes tell, and only they are checked before anything is built.
      const prior = state.jobs[job.job_id]?.hashes ?? [];
      const done = await committedOf(prior);
      if (done) {
        log(`job ${job.job_id} was already anchored: ${done}`);
        state.jobs[job.job_id] = { status: 'committed', hash: done, hashes: prior };
        save();
        return onSent(done);
      }
      // the cell as the chain has it now, never a remembered copy: a transaction that committed late shows up here
      const cell = await o.l1.readReputation(typeId);
      if (!cell) throw new Error('the reputation cell was not found');
      const cur = parseReputation(cell.data);
      // the receipt is ours but no recorded transaction of the job is committed (state lost): never add the job a second time
      if (cur.receipt?.job_id === job.job_id) throw new Error(`job ${job.job_id} is in the reputation cell, but none of its recorded transactions is committed`);
      const plan = await o.l1.planUpdateReputation(typeId, encodeReputation(applyJob(cur, job)));
      const entry = (state.jobs[job.job_id] ??= { status: 'pending', hash: plan.hash, hashes: [] });
      Object.assign(entry, { status: 'pending', hash: plan.hash });
      if (!entry.hashes.includes(plan.hash)) entry.hashes.push(plan.hash);
      state.last = job.job_id;
      save(); // the hash is on disk before the send
      let hash = plan.hash;
      try {
        const sent = await plan.send();
        if (sent !== plan.hash) {
          log(`the node returned ${sent} for a transaction built as ${plan.hash}`);
          entry.hashes.push(sent);
          Object.assign(entry, { hash: sent });
          hash = sent;
          save();
        }
      } catch (err) {
        log(`sending the anchor failed: ${failed(err)}`);
        // the node may have taken the transaction before the error: judge by its answers over the whole limit, not by one poll
        if ((await watchTx(o.l1, plan.hash, o)) === 'dropped') {
          entry.status = 'dropped';
          save();
          await o.l1.resetCache();
          await o.sleep(o.pollIntervalMs);
          continue;
        }
      }
      log(`anchor sent: job ${job.job_id}, transaction ${hash}`);
      const sentAt = o.now();
      onSent(hash);
      if ((await watchTx(o.l1, hash, o)) === 'committed') {
        log(`anchor confirmed: job ${job.job_id}, transaction ${hash}, ${o.now() - sentAt} ms`);
        entry.status = 'committed';
        save();
        return;
      }
      log(`anchor ${hash} was dropped, building it again`);
      entry.status = 'dropped';
      save();
      await o.l1.resetCache();
    }
    throw new Error(`anchor of job ${job.job_id} was not committed after ${MAX_ATTEMPTS} attempts`);
  }

  return {
    anchor(job_id, history) {
      const e = state.jobs[job_id];
      if (e && e.status !== 'dropped') return Promise.resolve(e.hash);
      const running = inflight.get(job_id);
      if (running) return running;
      let resolve!: (h: Hex) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<Hex>((res, rej) => ((resolve = res), (reject = rej)));
      inflight.set(job_id, promise);
      buildAnchorJob(job_id, history).then(
        (job) => {
          tail = tail
            .then(() => run(job, resolve))
            .catch((err) => (log(`anchor of job ${job_id} failed: ${failed(err)}`), reject(err)))
            .finally(() => inflight.delete(job_id));
        },
        (err) => (inflight.delete(job_id), reject(err)),
      );
      return promise;
    },

    status(job_id) {
      const e = state.jobs[job_id];
      return e && e.status !== 'dropped' ? { tx_hash: e.hash, status: e.status } : undefined;
    },

    resume() {
      tail = tail.then(settleLast).catch((err) => log(`following the last anchor failed: ${failed(err)}`));
    },
  };
}
