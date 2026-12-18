// Replay recording of every job (docs/modules/coordinator-replay.md): <dir>/<job_id>/ with manifest.json, events.jsonl,
// metrics.jsonl, blobs/<payment_hash>.bin and refs/<payment_hash>.json, in the layout of the contract (ReplayManifest).
// Fed by the same events the browser sockets get, plus `paid` from the shell (the blob and the references snapshot of an
// attempt, handed over only after its frame_paid). Writes of a job go through one queue; a failure never reaches the job.
import { appendFile, lstat, mkdir, readdir, readFile, rename, rm, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DemoSceneId, FrameMetrics, FrameRefs, Hex, JobEvent, NetworkInfo, ReplayManifest, Shannons, WorkerId } from '@framemesh/protocol';
import { JOB_ID, PAYMENT_HASH } from './server.ts';

/** an ended job is closed this long after its last event, once nothing is in flight: the final balances read still arrives */
export const QUIET_MS = 10_000;
/** hard limit: an ended job is closed this long after its end even if a payment is still in flight (REPLAY_TAIL_MAX_MS) */
export const TAIL_MAX_MS = 300_000;
/** one record stops growing at this size (REPLAY_JOB_MAX_BYTES): about twice the ~30 MB a recording should stay under */
export const JOB_MAX_BYTES = 64 * 1024 * 1024;
/** the records directory is pruned, oldest record first, to stay under this (REPLAY_MAX_BYTES) */
export const TOTAL_MAX_BYTES = 1024 * 1024 * 1024;
/** a record touched this recently is never pruned (it may be copied or read right now); a `.keep` file in it also protects it */
export const PRUNE_PROTECT_MS = 600_000;
/** events, metrics and the manifest may outgrow the cap by this fraction of it (blobs and refs stop at the cap itself):
 *  a record always ends with its normal last events, and can never grow without bound. 1/8 of 64 MB = 8 MiB, far more
 *  than the events of any real job (24 frames: well under 1 MB) */
export const EVENTS_MARGIN_DIVISOR = 8;
/** marker file of a record that is incomplete or damaged: its reader must not trust it as a whole */
export const DAMAGED_FILE = 'damaged.json';

/** the file operations used; tests replace them */
export interface ReplayFs {
  mkdir(path: string, recursive: boolean): Promise<unknown>;
  append(path: string, data: string): Promise<unknown>;
  truncate(path: string, length: number): Promise<unknown>;
  write(path: string, data: string | Uint8Array): Promise<unknown>;
  rename(from: string, to: string): Promise<unknown>;
  /** removes a file (used for a marker that could not be written whole) */
  remove?(path: string): Promise<unknown>;
}
const nodeFs: ReplayFs = {
  mkdir: (p, recursive) => mkdir(p, { recursive }),
  append: (p, d) => appendFile(p, d),
  truncate,
  write: (p, d) => writeFile(p, d),
  rename,
  remove: (p) => rm(p, { force: true }),
};

export interface ReplayOptions {
  /** absolute directory that holds one folder per job */
  dir: string;
  network: NetworkInfo;
  clock?: { now(): number };
  log?: (msg: string) => void;
  fs?: ReplayFs;
  /** quiet period after the last event of an ended job (default `QUIET_MS`) */
  graceMs?: number;
  /** hard limit after the end of a job (default `TAIL_MAX_MS`) */
  tailMaxMs?: number;
  /** a record stops growing at this many bytes (default `JOB_MAX_BYTES`) */
  jobMaxBytes?: number;
  /** the records directory is pruned to this many bytes, oldest first (default `TOTAL_MAX_BYTES`) */
  totalMaxBytes?: number;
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
  /** worker timings of each frame's latest frame_ready */
  measured: Map<number, { worker: WorkerId; render_ms: number; encrypt_ms: number }>;
  /** paid, verdict not yet seen */
  paid: Map<number, { payment_ms: number; fee: Shannons; blob_bytes: number }>;
  /** bytes of each file written so far: a failed append is cut back to the last whole line */
  size: Map<string, number>;
  /** the job's directory was created by this recorder (only then may a marker be written into it) */
  owned: boolean;
  /** bytes written to the record so far */
  bytes: number;
  /** references of a paid attempt that have not reached the queue yet (close() waits for them) */
  refsPending: Set<Promise<unknown>>;
  /** output.zip / output.mp4 still being built or written: the job is not released (and close() waits) until they settle */
  outPending: Set<Promise<unknown>>;
  /** bytes of the outputs written: their own cap (`jobMax`), apart from `bytes` */
  outBytes: number;
  /** latest encrypted attempt of each frame that has no verdict yet: a payment that may still end */
  inflight: Map<number, Hex>;
  ended: boolean;
  /** a blob or references did not fit under the cap: images are skipped from then on, events go on */
  capped: boolean;
  /** the fields of `damaged.json` so far */
  damage: Record<string, unknown>;
  /** a marker is on disk */
  marked: boolean;
  /** blobs written, by payment hash: only their references follow */
  written: Set<Hex>;
  timer?: ReturnType<typeof setTimeout>;
  hard?: ReturnType<typeof setTimeout>;
}

class LimitError extends Error {}

export function createReplayRecorder(o: ReplayOptions) {
  const fs = o.fs ?? nodeFs;
  const now = () => (o.clock ?? Date).now();
  const log = (m: string) => o.log?.(m);
  const jobs = new Map<string, JobState>();
  const pruning = new Set<Promise<void>>();
  const jobMax = o.jobMaxBytes ?? JOB_MAX_BYTES;
  const totalMax = o.totalMaxBytes ?? TOTAL_MAX_BYTES;
  const quietMs = o.graceMs ?? QUIET_MS;
  const tailMs = o.tailMaxMs ?? TAIL_MAX_MS;

  /** events, metrics and the manifest stop here; blobs and references stop at `jobMax` */
  const evMax = jobMax + Math.floor(jobMax / EVENTS_MARGIN_DIVISOR);
  /** `damaged.json` beside the record: the fields of every damage so far (an earlier `images_cut` is never lost), written
   *  through a temporary file and a rename, so a failed rewrite leaves the previous marker whole. When even that fails and
   *  there is no marker yet, an empty file is tried: it still reads as damaged. Returns the text for the log line. */
  const mark = async (s: JobState, patch: object) => {
    if (!s.owned) return '';
    Object.assign(s.damage, patch);
    const path = join(s.dir, DAMAGED_FILE);
    try {
      await fs.write(`${path}.tmp`, JSON.stringify({ ...s.damage, at: new Date(now()).toISOString() }));
      await fs.rename(`${path}.tmp`, path);
      s.marked = true;
      return `; marked ${DAMAGED_FILE}`;
    } catch {
      await Promise.resolve().then(() => fs.remove?.(`${path}.tmp`)).catch(() => {}); // only the temporary file
      if (s.marked) return `; rewriting ${DAMAGED_FILE} failed, the earlier one stays`;
      return await fs.write(path, '').then(
        () => ((s.marked = true), `; marking ${DAMAGED_FILE} failed, an empty one was left`),
        () => `; marking ${DAMAGED_FILE} failed`,
      );
    }
  };
  /** serialised, never rejects, never runs after a failure */
  const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? 'write failed';
  const enqueue = (id: string, s: JobState, task: () => Promise<unknown>) => {
    s.queue = s.queue.then(async () => {
      if (s.broken) return;
      try {
        await task();
      } catch (err) {
        s.broken = true;
        const limit = err instanceof LimitError;
        const reason = limit ? `size limit of ${evMax} bytes reached` : code(err);
        const cut = (err as { cut?: string }).cut;
        // the record on disk ends early (or holds a cut line): say so beside it, so nobody takes it for a whole one
        const marked = await mark(s, { reason, ...(cut ? { cut_line: true } : {}) });
        log(`replay recording of job ${id} stopped: ${reason}${cut ?? ''}${marked}`);
      }
    });
  };
  /** one whole line; when the write fails the file is cut back to its length before the line */
  const appendLine = async (s: JobState, path: string, line: string) => {
    const before = s.size.get(path) ?? 0;
    const len = Buffer.byteLength(line);
    if (s.bytes + len > evMax) throw new LimitError();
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
    s.size.set(path, before + len);
    s.bytes += len;
  };
  /** the first blob that does not fit under the cap: images stop from here on, events go on (the record must end with its
   *  normal last events) */
  const cut = async (s: JobState) => {
    if (s.capped) return;
    s.capped = true;
    const marked = await mark(s, { reason: `size limit of ${jobMax} bytes reached`, images_cut: true });
    log(`replay recording of job ${s.dir.split('/').pop()}: size limit reached, frames from here on have no image${marked}`);
  };
  /** readers never see half a file. `limit`: undefined = the manifest; `cap` = a blob (or references without a blob), under
   *  `jobMax` and only until the first cut; `margin` = references of a blob that was written, under the events limit, so a
   *  frame is never left with its blob and no references. Returns whether the file was written. */
  const atomic = async (s: JobState, path: string, data: string | Uint8Array, limit?: 'cap' | 'margin'): Promise<boolean> => {
    const len = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
    if ((limit === 'cap' && (s.capped || s.bytes + len > jobMax)) || (limit === 'margin' && s.bytes + len > evMax)) {
      await cut(s);
      return false;
    }
    await fs.write(`${path}.tmp`, data);
    await fs.rename(`${path}.tmp`, path);
    s.bytes += len;
    return true;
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
    clearTimeout(s.hard);
    void Promise.all(s.outPending).then(() => s.queue).then(() => jobs.get(id) === s && jobs.delete(id));
  };
  /** an ended job closes `quietMs` after its last event once no payment is in flight; `tailMs` after its end in any case */
  const schedule = (id: string, s: JobState) => {
    clearTimeout(s.timer);
    if (s.inflight.size === 0) s.timer = setTimeout(() => release(id, s), quietMs).unref();
  };
  /** the oldest records go first until the directory leaves room for one more full record; never a record of this process,
   *  one touched within PRUNE_PROTECT_MS, one with a `.keep` file, or a directory that is not a record (no manifest) */
  const pruneNow = async () => {
    const target = Math.max(0, totalMax - jobMax);
    let names: string[];
    try {
      names = await readdir(o.dir);
    } catch {
      return;
    }
    const rows: { name: string; bytes: number; newest: number; started: number; keep: boolean }[] = [];
    const walk = async (path: string): Promise<{ bytes: number; newest: number }> => {
      const st = await lstat(path); // a link is counted as a link, never followed
      if (!st.isDirectory()) return { bytes: st.size, newest: st.mtimeMs };
      let bytes = 0;
      let newest = st.mtimeMs;
      for (const n of await readdir(path)) {
        const r = await walk(join(path, n));
        bytes += r.bytes;
        newest = Math.max(newest, r.newest);
      }
      return { bytes, newest };
    };
    for (const name of names) {
      if (!JOB_ID.test(name)) continue;
      try {
        // a record is a real folder with a regular manifest.json of this recorder's version that names the folder's own job id;
        // anything else (a link, a stranger's folder, a garbage manifest) is not ours and is never touched
        const dir = join(o.dir, name);
        const mf = await lstat(join(dir, 'manifest.json'));
        if (!(await lstat(dir)).isDirectory() || !mf.isFile() || mf.size > 65_536) continue;
        const m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Partial<ReplayManifest> | null;
        if (m?.version !== 1 || m.job_id !== name) continue;
        const kept = await lstat(join(dir, '.keep')).then(() => true, () => false);
        rows.push({ name, ...(await walk(dir)), started: mf.mtimeMs, keep: kept || jobs.has(name) });
      } catch {
        // not a record, or it vanished meanwhile
      }
    }
    let total = rows.reduce((n, r) => n + r.bytes, 0);
    for (const r of rows.sort((a, b) => a.started - b.started)) {
      if (total <= target) break;
      if (r.keep || now() - r.newest < PRUNE_PROTECT_MS) continue;
      try {
        await rm(join(o.dir, r.name), { recursive: true, force: true });
        total -= r.bytes;
        log(`replay record ${r.name} removed (${r.bytes} bytes): the records directory is over its limit`);
      } catch (err) {
        log(`replay record ${r.name} could not be removed: ${code(err)}`);
      }
    }
    if (total > target) log('replay directory is over its limit; only protected records are left to remove');
  };
  /** one prune at a time: concurrent starts share the running one, so a record is removed and logged once */
  let pruneRun: Promise<void> | undefined;
  const prune = () => (pruneRun ??= pruneNow().finally(() => (pruneRun = undefined)));

  return {
    start(spec: JobSpec) {
      guard(() => {
        if (!JOB_ID.test(spec.job_id) || jobs.has(spec.job_id)) return;
        const dir = join(o.dir, spec.job_id);
        const s: JobState = { dir, queue: Promise.resolve(), broken: false, attempt: new Map(), measured: new Map(), paid: new Map(), size: new Map(), owned: false, bytes: 0, inflight: new Map(), ended: false, capped: false, damage: {}, marked: false, written: new Set(), refsPending: new Set(), outPending: new Set(), outBytes: 0 };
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
          s.owned = true;
          await fs.mkdir(join(dir, 'blobs'), false);
          await fs.mkdir(join(dir, 'refs'), false);
          await atomic(s, join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
          // room for this record: old ones go now (a failure here is logged and does not stop this job's recording)
          // (not on the job's queue: it reads the disk and must not hold the job's writes or its release)
          const run = prune().catch((err: unknown) => log(`replay pruning failed: ${code(err)}`));
          pruning.add(run);
          void run.finally(() => pruning.delete(run));
        });
      });
    },

    measured(job_id: string, k: number, worker: WorkerId, render_ms: number, encrypt_ms: number) {
      guard(() => void jobs.get(job_id)?.measured.set(k, { worker, render_ms, encrypt_ms }));
    },

    event(job_id: string, e: JobEvent) {
      guard(() => {
        const s = jobs.get(job_id);
        if (!s) return;
        enqueue(job_id, s, () => appendLine(s, join(s.dir, 'events.jsonl'), `${JSON.stringify(e)}\n`));
        if (e.type === 'frame_encrypted') {
          s.attempt.set(e.k, { hash: e.payment_hash, worker: e.worker });
          // after the end the core releases such an attempt unpaid and says nothing more: it is never in flight
          if (!s.ended) s.inflight.set(e.k, e.payment_hash);
        }
        else if (e.type === 'frame_paid') s.paid.set(e.k, { payment_ms: e.payment_ms, fee: e.fee, blob_bytes: 0 });
        else if (e.type === 'frame_verified') {
          const p = s.paid.get(e.k);
          s.paid.delete(e.k);
          s.inflight.delete(e.k);
          const a = s.attempt.get(e.k);
          if (a) {
          const m0 = s.measured.get(e.k);
          const m = m0?.worker === a.worker ? m0 : undefined; // only the attempt's own worker; 0 = the worker did not report (an old worker)
          const row: FrameMetrics = {
            k: e.k,
            worker: a.worker,
            render_ms: m?.render_ms ?? 0,
            encrypt_ms: m?.encrypt_ms ?? 0,
            payment_ms: p?.payment_ms ?? 0,
            verify_ms: e.verify_ms,
            blob_bytes: p?.blob_bytes ?? 0,
            fee: p?.fee ?? 0,
            verdict: e.verdict,
          };
          enqueue(job_id, s, () => appendLine(s, join(s.dir, 'metrics.jsonl'), `${JSON.stringify(row)}\n`));
          }
        } else if (e.type === 'job_state' && (e.status === 'done' || e.status === 'failed' || e.status === 'cancelled')) {
          if (!s.ended) s.hard = setTimeout(() => release(job_id, s), tailMs).unref();
          s.ended = true;
        }
        if (s.ended) schedule(job_id, s); // any event after the end moves the quiet period; a payment in flight holds it
      });
    },

    /** called after the attempt's frame_paid: only now its blob and references may reach the disk */
    paid(job_id: string, k: number, payment_hash: Hex, blob: Uint8Array | undefined, refs: Promise<FrameRefs>) {
      guard(() => {
        const s = jobs.get(job_id);
        if (!s || !PAYMENT_HASH.test(payment_hash) || s.attempt.get(k)?.hash !== payment_hash || !s.paid.has(k)) return;
        s.paid.get(k)!.blob_bytes = blob?.length ?? 0;
        if (blob) {
          enqueue(job_id, s, async () => {
            if (await atomic(s, join(s.dir, 'blobs', `${payment_hash}.bin`), blob, 'cap')) s.written.add(payment_hash);
          });
        }
        // a failed read of the references is logged by the shell; nothing is written for it
        const pending = refs.then(
          (r) =>
            guard(() =>
              enqueue(job_id, s, async () => {
                // references follow their blob: both or neither (a blob that was skipped leaves no references either)
                if (blob && !s.written.has(payment_hash)) return;
                await atomic(s, join(s.dir, 'refs', `${payment_hash}.json`), JSON.stringify(r), blob ? 'margin' : 'cap');
              }),
            ),
          () => {},
        );
        s.refsPending.add(pending);
        void pending.then(() => s.refsPending.delete(pending));
      });
    },

    /** output.zip / output.mp4 of an ended job, as the coordinator serves them, into the record folder (undefined = no such
     *  output: nothing is written). Whole files only (temporary name, rename), under their own cap of `jobMax` bytes; one that
     *  does not fit, a failed write, a job without a record or with a stopped, marked or cut record: one log line or nothing,
     *  and the record is never touched. The job stays held until the build and the write are over. */
    output(job_id: string, kind: 'zip' | 'mp4', bytes: Promise<Uint8Array | undefined>) {
      guard(() => {
        const s = jobs.get(job_id);
        if (!s) return;
        const name = `output.${kind}`;
        const done = bytes.then(
          (data) => {
            if (!data?.length) return;
            s.queue = s.queue.then(async () => {
              if (s.broken || s.marked || !s.owned) return;
              if (s.outBytes + data.length > jobMax) return log(`replay ${name} of job ${job_id} skipped: ${data.length} bytes do not fit the ${jobMax} byte limit`);
              const path = join(s.dir, name);
              try {
                await fs.write(`${path}.tmp`, data);
                await fs.rename(`${path}.tmp`, path);
                s.outBytes += data.length;
              } catch (err) {
                await Promise.resolve().then(() => fs.remove?.(`${path}.tmp`)).catch(() => {});
                log(`replay ${name} of job ${job_id} not written: ${code(err)}`);
              }
            });
          },
          () => {},
        );
        s.outPending.add(done);
        void done.then(() => s.outPending.delete(done));
        if (s.ended) schedule(job_id, s); // a job that is already quiet gets its release re-armed after the output
      });
    },

    /** shutdown: waits for the queues of all jobs */
    async close() {
      for (const s of jobs.values()) {
        clearTimeout(s.timer);
        clearTimeout(s.hard);
      }
      let t: ReturnType<typeof setTimeout> | undefined;
      const giveUp = new Promise<void>((r) => (t = setTimeout(r, o.closeMs ?? 5000)).unref());
      // the references of a paid attempt reach the queue through a promise: wait for it, then for the queue it joined
      const drained = Promise.all(
        [...jobs.values()].map(async (s) => {
          await Promise.all(s.refsPending);
          await Promise.all(s.outPending);
          await s.queue;
        }),
      ).then(() => Promise.all(pruning));
      await Promise.race([drained, giveUp]);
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
