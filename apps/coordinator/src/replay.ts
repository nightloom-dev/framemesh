// Replay recording of every job (docs/modules/coordinator-replay.md): <dir>/<job_id>/ with manifest.json, events.jsonl,
// metrics.jsonl, blobs/<payment_hash>.bin and refs/<payment_hash>.json, in the layout of the contract (ReplayManifest).
// Fed by the same events the browser sockets get, plus `paid` from the shell (the blob and the references snapshot of an
// attempt, handed over only after its frame_paid). Writes of a job go through one queue; a failure never reaches the job.
import { appendFile, mkdir, rename, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DemoSceneId, FrameMetrics, FrameRefs, Hex, JobEvent, NetworkInfo, ReplayManifest, Shannons, WorkerId } from '@framemesh/protocol';
import { JOB_ID, PAYMENT_HASH } from './server.ts';

/** the state of an ended job stays this long: the last balances event and a payment that was in flight still arrive */
export const END_GRACE_MS = 120_000;

/** the file operations used; tests replace them */
export interface ReplayFs {
  mkdir(path: string, recursive: boolean): Promise<unknown>;
  append(path: string, data: string): Promise<unknown>;
  truncate(path: string, length: number): Promise<unknown>;
  write(path: string, data: string | Uint8Array): Promise<unknown>;
  rename(from: string, to: string): Promise<unknown>;
}
const nodeFs: ReplayFs = {
  mkdir: (p, recursive) => mkdir(p, { recursive }),
  append: (p, d) => appendFile(p, d),
  truncate,
  write: (p, d) => writeFile(p, d),
  rename,
};

export interface ReplayOptions {
  /** absolute directory that holds one folder per job */
  dir: string;
  network: NetworkInfo;
  clock?: { now(): number };
  log?: (msg: string) => void;
  fs?: ReplayFs;
  graceMs?: number;
  /** `close()` gives up on the queues after this many ms (default 5000) */
  closeMs?: number;
}

export interface JobSpec {
  job_id: string;
  scene: DemoSceneId | 'upload';
  frames: number;
  price: Shannons;
}

interface JobState {
  dir: string;
  queue: Promise<void>;
  /** the first failed write stops the job's recording: what is on disk stays a consistent prefix */
  broken: boolean;
  /** latest attempt of each frame */
  attempt: Map<number, { hash: Hex; worker: WorkerId }>;
  /** paid, verdict not yet seen */
  paid: Map<number, { payment_ms: number; fee: Shannons; blob_bytes: number }>;
  /** bytes of each file written so far: a failed append is cut back to the last whole line */
  size: Map<string, number>;
  timer?: ReturnType<typeof setTimeout>;
}

export function createReplayRecorder(o: ReplayOptions) {
  const fs = o.fs ?? nodeFs;
  const now = () => (o.clock ?? Date).now();
  const log = (m: string) => o.log?.(m);
  const jobs = new Map<string, JobState>();

  /** serialised, never rejects, never runs after a failure */
  const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? 'write failed';
  const enqueue = (id: string, s: JobState, task: () => Promise<unknown>) => {
    s.queue = s.queue.then(async () => {
      if (s.broken) return;
      try {
        await task();
      } catch (err) {
        s.broken = true;
        log(`replay recording of job ${id} stopped: ${code(err)}${(err as { cut?: string }).cut ?? ''}`);
      }
    });
  };
  /** one whole line; when the write fails the file is cut back to its length before the line */
  const appendLine = async (s: JobState, path: string, line: string) => {
    const before = s.size.get(path) ?? 0;
    try {
      await fs.append(path, line);
    } catch (err) {
      try {
        await fs.truncate(path, before);
      } catch (cutErr) {
        throw Object.assign(err as object, { cut: `; cutting the partial line failed: ${code(cutErr)}` });
      }
      throw err;
    }
    s.size.set(path, before + Buffer.byteLength(line));
  };
  /** readers never see half a file */
  const atomic = async (path: string, data: string | Uint8Array) => {
    await fs.write(`${path}.tmp`, data);
    await fs.rename(`${path}.tmp`, path);
  };
  const guard = (fn: () => void) => {
    try {
      fn();
    } catch (err) {
      log(`replay recorder error: ${err instanceof Error ? err.message : 'error'}`);
    }
  };
  const release = (id: string, s: JobState) => {
    clearTimeout(s.timer);
    void s.queue.then(() => jobs.get(id) === s && jobs.delete(id));
  };

  return {
    start(spec: JobSpec) {
      guard(() => {
        if (!JOB_ID.test(spec.job_id) || jobs.has(spec.job_id)) return;
        const dir = join(o.dir, spec.job_id);
        const s: JobState = { dir, queue: Promise.resolve(), broken: false, attempt: new Map(), paid: new Map(), size: new Map() };
        jobs.set(spec.job_id, s);
        const manifest: ReplayManifest = {
          version: 1,
          run: spec.job_id,
          job_id: spec.job_id,
          scene: spec.scene,
          frames: spec.frames,
          price: spec.price,
          started_at: new Date(now()).toISOString(),
          network: o.network,
        };
        enqueue(spec.job_id, s, async () => {
          await fs.mkdir(o.dir, true);
          try {
            await fs.mkdir(dir, false);
          } catch (err) {
            // an existing directory belongs to an older run: nothing of it is touched
            if (code(err) === 'EEXIST') throw Object.assign(err as object, { code: 'EEXIST (directory exists, job not recorded)' });
            throw err;
          }
          await fs.mkdir(join(dir, 'blobs'), false);
          await fs.mkdir(join(dir, 'refs'), false);
          await atomic(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
        });
      });
    },

    event(job_id: string, e: JobEvent) {
      guard(() => {
        const s = jobs.get(job_id);
        if (!s) return;
        enqueue(job_id, s, () => appendLine(s, join(s.dir, 'events.jsonl'), `${JSON.stringify(e)}\n`));
        if (e.type === 'frame_encrypted') s.attempt.set(e.k, { hash: e.payment_hash, worker: e.worker });
        else if (e.type === 'frame_paid') s.paid.set(e.k, { payment_ms: e.payment_ms, fee: e.fee, blob_bytes: 0 });
        else if (e.type === 'frame_verified') {
          const p = s.paid.get(e.k);
          s.paid.delete(e.k);
          const a = s.attempt.get(e.k);
          if (!a) return;
          // render_ms and encrypt_ms happen on the worker and are not reported to the coordinator: 0 = unknown
          const row: FrameMetrics = {
            k: e.k,
            worker: a.worker,
            render_ms: 0,
            encrypt_ms: 0,
            payment_ms: p?.payment_ms ?? 0,
            verify_ms: e.verify_ms,
            blob_bytes: p?.blob_bytes ?? 0,
            fee: p?.fee ?? 0,
            verdict: e.verdict,
          };
          enqueue(job_id, s, () => appendLine(s, join(s.dir, 'metrics.jsonl'), `${JSON.stringify(row)}\n`));
        } else if (e.type === 'job_state' && (e.status === 'done' || e.status === 'failed' || e.status === 'cancelled')) {
          // a paid attempt still without a verdict gets one more period, then the state goes anyway
          let again = true;
          const wait = () => {
            if (s.paid.size && again) {
              again = false;
              s.timer = setTimeout(wait, o.graceMs ?? END_GRACE_MS).unref();
            } else release(job_id, s);
          };
          s.timer = setTimeout(wait, o.graceMs ?? END_GRACE_MS).unref();
        }
      });
    },

    /** called after the attempt's frame_paid: only now its blob and references may reach the disk */
    paid(job_id: string, k: number, payment_hash: Hex, blob: Uint8Array | undefined, refs: Promise<FrameRefs>) {
      guard(() => {
        const s = jobs.get(job_id);
        if (!s || !PAYMENT_HASH.test(payment_hash) || s.attempt.get(k)?.hash !== payment_hash || !s.paid.has(k)) return;
        s.paid.get(k)!.blob_bytes = blob?.length ?? 0;
        if (blob) enqueue(job_id, s, () => atomic(join(s.dir, 'blobs', `${payment_hash}.bin`), blob));
        // a failed read of the references is logged by the shell; nothing is written for it
        refs.then(
          (r) => guard(() => enqueue(job_id, s, () => atomic(join(s.dir, 'refs', `${payment_hash}.json`), JSON.stringify(r)))),
          () => {},
        );
      });
    },

    /** shutdown: waits for the queues of all jobs */
    async close() {
      for (const s of jobs.values()) clearTimeout(s.timer);
      let t: ReturnType<typeof setTimeout> | undefined;
      const giveUp = new Promise<void>((r) => (t = setTimeout(r, o.closeMs ?? 5000)).unref());
      await Promise.race([Promise.all([...jobs.values()].map((s) => s.queue)), giveUp]);
      clearTimeout(t);
      jobs.clear();
    },

    /** jobs still held (tests) */
    get open() {
      return jobs.size;
    },
  };
}

export type ReplayRecorder = ReturnType<typeof createReplayRecorder>;
