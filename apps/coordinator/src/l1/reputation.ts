// Reputation Cell data (SPEC 7.2): cumulative counters per worker and the last receipt, JSON in UTF-8.
import { merkleRoot } from '@framemesh/protocol';
import type { Hex, JobEvent, WorkerId } from '@framemesh/protocol';
import { WORKER_IDS } from '../config.ts';
import { JOB_ID } from '../ids.ts';

/**
 * The cell's data never exceeds this many bytes: the cell is paid by its length (126 CKB + data bytes) and the signer
 * pays every growth. The shape is fixed (three workers, one receipt) so a normal cell stays near 350 bytes and even
 * every counter at 2^53 gives about 540: the bound is a guard that does not trip in practice. At the bound the cell holds 1150 CKB.
 */
export const MAX_REPUTATION_BYTES = 1024;

export interface Counters {
  verified: number;
  failed: number;
  cb_trips: number;
}
export interface Receipt extends Counters {
  job_id: string;
  /** SHA-256 merkle root of the payment hashes of the job's paid frames, in payment order */
  merkle_root: Hex;
}
export interface Reputation {
  v: 1;
  kind: 'framemesh-reputation';
  workers: Record<WorkerId, Counters>;
  receipt: Receipt | null;
}
/** What one finished job adds to the cell. */
export interface AnchorJob {
  job_id: string;
  deltas: Record<WorkerId, Counters>;
  receipt: Receipt;
}

const zero = (): Counters => ({ verified: 0, failed: 0, cb_trips: 0 });
const perWorker = (): Record<WorkerId, Counters> => ({ w1: zero(), w2: zero(), w3: zero() });
export const emptyReputation = (): Reputation => ({ v: 1, kind: 'framemesh-reputation', workers: perWorker(), receipt: null });

/** Counters and the receipt of a finished job, from its event history alone (the coordinator keeps it in memory). */
export async function buildAnchorJob(job_id: string, history: JobEvent[]): Promise<AnchorJob> {
  /** the paid attempt of each frame: its hash and the worker who made it */
  const attempt = new Map<number, { hash: Hex; worker: WorkerId }>();
  const paid: Hex[] = [];
  const deltas = perWorker();
  const total = zero();
  for (const e of history) {
    if (e.type === 'frame_encrypted') attempt.set(e.k, { hash: e.payment_hash, worker: e.worker });
    else if (e.type === 'frame_paid') {
      const a = attempt.get(e.k);
      if (a) paid.push(a.hash);
    } else if (e.type === 'frame_verified' && e.verdict !== 'HASH_MISMATCH') {
      // HASH_MISMATCH is our own bug (coordinator.md), not the worker's result: counted nowhere
      const key = e.verdict === 'PASS' ? 'verified' : 'failed';
      total[key]++;
      // the verdict is about the attempt just paid: the worker of the latest frame_encrypted of that frame
      const w = attempt.get(e.k)?.worker;
      if (w) deltas[w][key]++;
    } else if (e.type === 'circuit_breaker') {
      total.cb_trips++;
      deltas[e.worker].cb_trips++;
    }
  }
  return { job_id, deltas, receipt: { job_id, ...total, merkle_root: await merkleRoot(paid) } };
}

/** The cell as it will be after this job: counters from the cell just read (the chain's state), plus the job once. */
export function applyJob(cur: Reputation, job: AnchorJob): Reputation {
  const workers = perWorker();
  for (const w of WORKER_IDS) {
    for (const key of ['verified', 'failed', 'cb_trips'] as const) workers[w][key] = cur.workers[w][key] + job.deltas[w][key];
  }
  return { ...cur, workers, receipt: job.receipt };
}

export function encodeReputation(r: Reputation): string {
  const text = JSON.stringify(r);
  if (Buffer.byteLength(text) > MAX_REPUTATION_BYTES) throw new Error(`reputation data would exceed ${MAX_REPUTATION_BYTES} bytes`);
  for (const w of WORKER_IDS) for (const v of Object.values(r.workers[w])) if (!Number.isSafeInteger(v)) throw new Error('reputation counter overflow');
  return text;
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isCounters = (v: unknown): v is Counters => !!v && isCount((v as Counters).verified) && isCount((v as Counters).failed) && isCount((v as Counters).cb_trips);

/** Throws on anything that is not our data: a foreign cell under our Type ID is never overwritten. */
export function parseReputation(text: string): Reputation {
  let r: Reputation;
  try {
    r = JSON.parse(text) as Reputation;
  } catch {
    throw new Error('the reputation cell does not hold JSON');
  }
  const okReceipt =
    r?.receipt === null ||
    (!!r?.receipt && JOB_ID.test(r.receipt.job_id) && isCounters(r.receipt) && /^0x[0-9a-f]{64}$/.test(r.receipt.merkle_root));
  if (r?.v !== 1 || r.kind !== 'framemesh-reputation' || !r.workers || !WORKER_IDS.every((w) => isCounters(r.workers[w])) || !okReceipt) {
    throw new Error('the reputation cell does not hold our data');
  }
  return r;
}
