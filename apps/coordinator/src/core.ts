// Coordinator core: jobs, frames, queue, dispatcher, event history. No network, no timers:
// everything outside is a port (see docs/modules/coordinator.md).
import type {
  CbReason,
  CoordinatorMessage,
  CreateJobResponse,
  DemoSceneId,
  Hex,
  JobControlResponse,
  JobEvent,
  JobInfo,
  JobStatus,
  Resolution,
  Shannons,
  Verdict,
  VerifyResult,
  WorkerId,
  WorkerMessage,
} from '@framemesh/protocol';
import { WORKER_IDS } from '@framemesh/protocol';

export interface JobSpec {
  job_id: string;
  scene: DemoSceneId | 'upload';
  frames: number;
  price: Shannons;
  spp: number;
  res: Resolution;
  /** base of seed_k = seed + k */
  seed: number;
}

/** What the worker announced for one frame (frame_ready) plus what the core knows. */
export interface AttemptDraft {
  job_id: string;
  k: number;
  worker: WorkerId;
  price: Shannons;
  invoice: string;
  nonce: Hex;
  aad: string;
}
/** One try of one frame, identified by the payment hash of its invoice. */
export interface Attempt extends AttemptDraft {
  payment_hash: Hex;
}

export type PayOutcome =
  | { ok: true; preimage: Hex; fee: Shannons; payment_ms: number }
  /**
   * this one attempt failed (route, timeout): nobody's fault; the core decides about the single retry (SPEC 4.4).
   * It is returned only when the payment is final (the node reports Failed or has no session): while a payment may
   * still settle, `pay` stays pending and the worker stays held. `reason` is for the log, never a key.
   */
  | { ok: false; reason?: string };

export interface Payments {
  /** SPEC 4.4 step 1: parse and check the invoice; ok:false = INVOICE_FAIL. Returns the attempt's payment_hash. */
  check(draft: AttemptDraft): Promise<{ ok: true; payment_hash: Hex } | { ok: false }>;
  /** ONE send_payment + poll; no retry inside, the core retries once and never for a paused or cancelled job */
  pay(attempt: Attempt): Promise<PayOutcome>;
  /** Authoritative verdict. Throws on a coordinator-side bug (bad reference): frame is re-queued, no ban. */
  verify(attempt: Attempt, preimage: Hex): Promise<VerifyResult>;
}

export interface Ports {
  clock: { now(): number };
  workers: { send(worker: WorkerId, msg: CoordinatorMessage): void };
  payments: Payments;
  /**
   * Started when `assign` is sent for frame k, in parallel with the worker's render; the frame is not paid before it has
   * resolved. A rejection re-queues the frame (counts toward MAX_REQUEUES) once the worker has answered; no fault.
   */
  references: { prepare(job_id: string, k: number): void | Promise<void> };
  log?: (msg: string, err?: unknown) => void;
}

export interface Options {
  /** seconds per frame for one worker, used for eta_s only */
  est_frame_s?: number;
}

export type ControlResult = { ok: true; value: JobControlResponse } | { ok: false; error: 'not_found' | 'bad_state' };

/** A frame attempt as the HTTP shell sees it (blob and refs by payment hash). */
export interface AttemptView {
  payment_hash: Hex;
  k: number;
  worker: WorkerId;
  paid: boolean;
  verdict?: Verdict;
}
interface AttemptRec extends Attempt {
  paid: boolean;
  verdict?: Verdict;
}

/** Re-queues that are nobody's fault, per frame, before the job fails (assumption, see module note). */
export const MAX_REQUEUES = 3;
/** The worker's own faults (frame_error, disconnect with a frame) per job before it is excluded from that job. */
export const MAX_WORKER_FAULTS = 3;

type FrameState = 'pending' | 'assigned' | 'encrypted' | 'paid' | 'verified';
interface Frame {
  k: number;
  state: FrameState;
  attempts: AttemptRec[];
  requeues: number;
  /** the worker that last failed this frame by its own fault: the frame avoids it while another worker can take it */
  avoid?: WorkerId;
  verdict?: { worker: WorkerId; verdict: Verdict };
}
/** A worker holds at most one slot; it is released only when its frame is verified, failed or re-queued. */
interface Slot {
  job: Job;
  frame: Frame;
  worker: WorkerId;
  /** references.prepare of this attempt; rejects when it fails */
  prepared: Promise<void>;
  /** 'ready': from here on the frame may be paid and verified; 'failed': the attempt is dropped unpaid */
  refs: 'preparing' | 'ready' | 'failed';
  ready: boolean;
  paying: boolean;
  pays: number;
}
interface Job {
  spec: JobSpec;
  status: JobStatus;
  frames: Frame[];
  events: JobEvent[];
  subs: Set<(e: JobEvent) => void>;
  banned: Set<WorkerId>;
  /** own faults per worker in this job; MAX_WORKER_FAULTS of them put the worker in `excluded` (no event, not a ban) */
  faults: Map<WorkerId, number>;
  excluded: Set<WorkerId>;
  lastPos?: number;
}

type Draft<E = JobEvent> = E extends unknown ? Omit<E, 'ts'> : never;

const WORKERS = WORKER_IDS;
// HASH_MISMATCH is not a CB reason: the node never settles a payment whose preimage does not hash to payment_hash
// (A-1), so it means a bug on our side. Wrong key with a valid preimage (rogue wrong_key) is GCM_AUTH_FAIL.
const CB_REASON: Record<Exclude<Verdict, 'PASS' | 'HASH_MISMATCH'>, CbReason> = {
  GCM_AUTH_FAIL: 'GCM_AUTH_FAIL',
  SSIM_FAIL: 'SSIM_FAIL',
  TILE_FAIL: 'TILE_FAIL',
};

const view = (a: AttemptRec): AttemptView => ({
  payment_hash: a.payment_hash,
  k: a.k,
  worker: a.worker,
  paid: a.paid,
  ...(a.verdict ? { verdict: a.verdict } : {}),
});

export function createCoordinator(ports: Ports, opts: Options = {}) {
  const estFrameS = opts.est_frame_s ?? 5;
  const jobs = new Map<string, Job>();
  const queue: Job[] = [];
  let live: Job | undefined; // running or paused: the one lock
  const connected = new Set<WorkerId>();
  const busy = new Map<WorkerId, Slot>();

  const log = (msg: string, err?: unknown) => ports.log?.(msg, err);
  const later = (fn: () => void | Promise<void>) => {
    void (async () => fn())().catch((err) => log('background task failed', err));
  };

  /** a port that throws must not leave the worker stuck: log, free the slot, frame back to the queue */
  const guarded = (slot: Slot, reason: string, fn: () => Promise<void>) =>
    later(() =>
      fn().catch((err) => {
        log(`port failed: ${reason}`, err);
        if (busy.get(slot.worker) === slot) release(slot, reason);
      }),
    );

  function emit(job: Job, draft: Draft) {
    const e = { ...draft, ts: ports.clock.now() } as JobEvent;
    job.events.push(e);
    for (const fn of job.subs) {
      try {
        fn(e);
      } catch (err) {
        log('subscriber failed', err);
      }
    }
  }

  const remaining = (job: Job) => job.frames.filter((f) => f.state !== 'verified').length;

  function queueInfo(job: Job) {
    const i = queue.indexOf(job);
    let ahead = live ? remaining(live) : 0;
    for (const j of queue.slice(0, i)) ahead += j.spec.frames;
    return { position: i + 1, eta_s: Math.ceil((ahead * estFrameS) / Math.max(1, connected.size)) };
  }

  /** job_state for queued jobs whose position changed */
  function announceQueue() {
    for (const job of queue) {
      const { position, eta_s } = queueInfo(job);
      if (job.lastPos === position) continue;
      job.lastPos = position;
      emit(job, { type: 'job_state', status: 'queued', position, eta_s });
    }
  }

  function promote() {
    if (live || !queue.length) return;
    live = queue.shift();
    if (!live) return;
    live.status = 'running';
    emit(live, { type: 'job_state', status: 'running' });
    pump();
  }

  /** lock released */
  function finish(job: Job, status: 'done' | 'failed' | 'cancelled') {
    job.status = status;
    emit(job, { type: 'job_state', status });
    if (status === 'done') emit(job, { type: 'job_done' });
    if (live === job) live = undefined;
    promote();
    announceQueue();
  }

  function checkTerminal(job: Job) {
    if (live !== job) return;
    if (remaining(job) === 0) finish(job, 'done');
    else if (WORKERS.every((w) => job.banned.has(w) || job.excluded.has(w))) finish(job, 'failed');
  }

  function pump() {
    const job = live;
    if (!job || job.status !== 'running') return;
    // A worker that skipped a frame because another one was idle must look again once that one took something:
    // repeat until a pass assigns nothing (every extra pass follows an assign, which takes an idle worker: at most 3).
    for (let assigned = true; assigned; ) {
      assigned = false;
      for (const w of WORKERS) {
        if (!connected.has(w) || busy.has(w) || job.banned.has(w) || job.excluded.has(w)) continue;
        // a frame this worker just failed waits only while another eligible worker is idle right now; otherwise the
        // fault counter bounds the return to the same worker
        const other = WORKERS.some((o) => o !== w && connected.has(o) && !busy.has(o) && !job.banned.has(o) && !job.excluded.has(o));
        const frame = job.frames.find((f) => f.state === 'pending' && (f.avoid !== w || !other));
        if (frame) {
          assign(job, frame, w);
          assigned = true;
        }
      }
    }
  }

  /**
   * The slot is taken, frame_assigned is emitted and `assign` goes out at once; the references are prepared while the
   * worker renders. The frame is not paid before they are ready (`settle` waits). A failed preparation re-queues the
   * frame (`prepare_failed`, nobody's fault; a later frame_assigned follows) once the worker has answered this attempt
   * or left. The worker is not cancelled: its answer carries no attempt id, so a late answer of a cancelled render
   * would be taken for the next attempt of the same frame.
   * ponytail: the frame waits for the end of a render nobody pays for; re-queue at once to other workers if it matters.
   */
  function assign(job: Job, frame: Frame, worker: WorkerId) {
    const { spec } = job;
    frame.state = 'assigned';
    const slot: Slot = { job, frame, worker, prepared: Promise.resolve(), refs: 'preparing', ready: false, paying: false, pays: 0 };
    slot.prepared = (async () => {
      await ports.references.prepare(spec.job_id, frame.k);
      slot.refs = 'ready';
    })();
    busy.set(worker, slot);
    emit(job, { type: 'frame_assigned', k: frame.k, worker });
    ports.workers.send(worker, {
      type: 'assign',
      job_id: spec.job_id,
      k: frame.k,
      seed_k: spec.seed + frame.k,
      spp: spec.spp,
      res: spec.res,
      scene: spec.scene,
      price: spec.price,
    });
    guarded(slot, 'prepare_failed', () =>
      slot.prepared.catch((err) => {
        slot.refs = 'failed';
        if (slot.ready || busy.get(worker) !== slot) throw err; // answered already: re-queued now
        log(`port failed: prepare_failed, frame ${frame.k} is re-queued when ${worker} answers`, err);
      }),
    );
  }

  /** tell the job's workers to stop; frames in payment or verification keep their worker until the verdict */
  function stop(job: Job) {
    for (const slot of [...busy.values()]) {
      if (slot.job !== job) continue;
      ports.workers.send(slot.worker, { type: 'cancel', job_id: job.spec.job_id });
      if (!slot.paying && slot.frame.state !== 'paid') busy.delete(slot.worker);
    }
  }

  /**
   * Frees the worker; the frame goes back to the queue (not a verified one). `reason` = a re-queue that is nobody's
   * fault: counted per frame, MAX_REQUEUES of them fail the job.
   */
  function release(slot: Slot, reason?: string) {
    const { job, frame } = slot;
    if (busy.get(slot.worker) === slot) busy.delete(slot.worker);
    if (frame.state !== 'verified') frame.state = 'pending';
    if (reason) {
      frame.requeues++;
      log(`job ${job.spec.job_id} frame ${frame.k} re-queued: ${reason} (${frame.requeues}/${MAX_REQUEUES})`);
      if (frame.requeues >= MAX_REQUEUES && live === job) {
        log(`job ${job.spec.job_id} failed: frame ${frame.k} re-queued ${MAX_REQUEUES} times, last reason ${reason}`);
        stop(job);
        finish(job, 'failed');
      }
    }
    checkTerminal(job);
    pump();
  }

  /** the worker's own fault (frame_error, disconnect): counted per worker in the job, never per frame */
  function fault(slot: Slot, reason: string) {
    const { job, frame, worker } = slot;
    frame.avoid = worker;
    const n = (job.faults.get(worker) ?? 0) + 1;
    job.faults.set(worker, n);
    log(`job ${job.spec.job_id} frame ${frame.k} re-queued: ${reason} by ${worker} (${n}/${MAX_WORKER_FAULTS})`);
    if (n === MAX_WORKER_FAULTS) {
      job.excluded.add(worker);
      log(`job ${job.spec.job_id}: worker ${worker} excluded until the job ends after ${n} faults`);
    }
    release(slot);
  }

  function ban(slot: Slot, reason: CbReason, loss: Shannons) {
    const { job, frame, worker } = slot;
    job.banned.add(worker);
    emit(job, { type: 'circuit_breaker', k: frame.k, worker, reason, loss });
    release(slot);
  }

  async function receive(slot: Slot, msg: Extract<WorkerMessage, { type: 'frame_ready' }>) {
    const { job, frame, worker } = slot;
    const draft: AttemptDraft = {
      job_id: job.spec.job_id,
      k: frame.k,
      worker,
      price: job.spec.price,
      invoice: msg.invoice,
      nonce: msg.nonce,
      aad: msg.aad,
    };
    const checked = await ports.payments.check(draft);
    if (busy.get(worker) !== slot) return; // worker left or job cancelled meanwhile
    if (!checked.ok) return ban(slot, 'INVOICE_FAIL', 0);
    const attempt: AttemptRec = { ...draft, payment_hash: checked.payment_hash, paid: false };
    frame.attempts.push(attempt);
    frame.state = 'encrypted';
    emit(job, {
      type: 'frame_encrypted',
      k: frame.k,
      worker,
      invoice: attempt.invoice,
      payment_hash: attempt.payment_hash,
      nonce: attempt.nonce,
      aad: attempt.aad,
    });
    if (job.status === 'running') await settle(slot, attempt);
    else if (job.status !== 'paused') release(slot); // failed, cancelled, done: nothing to pay; paused waits for resume
  }

  /** pay (one retry), then verify; the slot is held until the verdict. An attempt is paid at most once. */
  async function settle(slot: Slot, attempt: AttemptRec) {
    const { job, frame, worker } = slot;
    // Nothing is paid before the references are ready (the check after the payment needs them). A failed preparation
    // has re-queued the frame: that attempt is dropped unpaid. Paused: resume settles again. `paying` is set right after
    // this await, so concurrent settles (receive, resume) pay once.
    if (slot.refs !== 'ready') await slot.prepared.catch(() => undefined);
    if (slot.refs !== 'ready' || busy.get(worker) !== slot || job.status !== 'running' || slot.paying) return;
    const where = `job ${job.spec.job_id} frame ${frame.k} ${attempt.payment_hash}`;
    slot.paying = true;
    const paid = await ports.payments.pay(attempt);
    if (!paid.ok) {
      slot.paying = false;
      slot.pays++;
      log(`${where}: payment attempt ${slot.pays} failed${paid.reason ? `: ${paid.reason}` : ''}`);
      if (slot.pays >= 2) return release(slot, 'route_failure');
      if (job.status === 'running') return settle(slot, attempt);
      if (job.status === 'paused') return; // no new payment until resume
      return release(slot, 'route_failure'); // failed, cancelled, done: nobody will resume this payment
    }
    attempt.paid = true;
    frame.state = 'paid';
    emit(job, { type: 'frame_paid', k: frame.k, preimage: paid.preimage, fee: paid.fee, payment_ms: paid.payment_ms });
    let v: VerifyResult;
    try {
      v = await ports.payments.verify(attempt, paid.preimage);
    } catch (err) {
      log(`${where}: verify failed on our side`, err);
      return release(slot, 'verify_failed');
    }
    attempt.verdict = v.verdict;
    emit(job, {
      type: 'frame_verified',
      k: frame.k,
      ssim: v.ssim,
      tile_score: v.tile_score,
      laplace_ratio: v.laplace_ratio,
      verify_ms: v.verify_ms,
      verdict: v.verdict,
    });
    if (v.verdict === 'HASH_MISMATCH') return release(slot, 'hash_mismatch'); // our bug (A-1), not a cheat
    frame.verdict = { worker, verdict: v.verdict };
    if (v.verdict === 'PASS') {
      frame.state = 'verified';
      release(slot);
    } else {
      ban(slot, CB_REASON[v.verdict], job.spec.price + paid.fee);
    }
  }

  function control(job_id: string, from: JobStatus[], act: (job: Job) => void): ControlResult {
    const job = jobs.get(job_id);
    if (!job) return { ok: false, error: 'not_found' };
    if (!from.includes(job.status)) return { ok: false, error: 'bad_state' };
    act(job);
    return { ok: true, value: { job_id, status: job.status } };
  }

  return {
    submit(spec: JobSpec): CreateJobResponse {
      if (!Number.isInteger(spec.frames) || spec.frames < 1) throw new Error(`bad frame count ${spec.frames}`);
      if (jobs.has(spec.job_id)) throw new Error(`duplicate job ${spec.job_id}`);
      const frames = Array.from({ length: spec.frames }, (_, k): Frame => ({ k, state: 'pending', attempts: [], requeues: 0 }));
      const job: Job = { spec, status: 'queued', frames, events: [], subs: new Set(), banned: new Set(), faults: new Map(), excluded: new Set() };
      jobs.set(spec.job_id, job);
      queue.push(job);
      promote();
      announceQueue();
      return { job_id: spec.job_id, status: job.status, ...(job.status === 'queued' ? queueInfo(job) : {}) };
    },

    info(job_id: string): JobInfo | undefined {
      const job = jobs.get(job_id);
      if (!job) return undefined;
      const done = job.frames.filter((f) => f.verdict);
      return {
        job_id,
        scene: job.spec.scene,
        status: job.status,
        frames: job.spec.frames,
        price: job.spec.price,
        ...(job.status === 'queued' ? queueInfo(job) : {}),
        verified: job.frames.filter((f) => f.state === 'verified').length,
        verdicts: done.map((f) => ({ k: f.k, worker: f.verdict!.worker, verdict: f.verdict!.verdict })),
      };
    },

    pause: (id: string) =>
      control(id, ['running'], (job) => {
        job.status = 'paused';
        emit(job, { type: 'job_state', status: 'paused' });
      }),

    resume: (id: string) =>
      control(id, ['paused'], (job) => {
        job.status = 'running';
        emit(job, { type: 'job_state', status: 'running' });
        for (const slot of busy.values()) {
          const a = slot.frame.attempts.at(-1);
          if (slot.job === job && slot.frame.state === 'encrypted' && !slot.paying && a) guarded(slot, 'port_failed', () => settle(slot, a));
        }
        pump();
      }),

    /** tells every worker holding a frame of the job to stop; frames already being paid or verified finish */
    cancel: (id: string) =>
      control(id, ['queued', 'running', 'paused'], (job) => {
        const wasQueued = job.status === 'queued';
        stop(job);
        if (wasQueued) queue.splice(queue.indexOf(job), 1);
        finish(job, 'cancelled');
      }),

    workerConnected(w: WorkerId) {
      connected.add(w);
      pump();
    },

    /** a frame not yet encrypted goes back to the queue (no ban); one in payment or verification stays with the worker */
    workerDisconnected(w: WorkerId) {
      connected.delete(w);
      const slot = busy.get(w);
      if (slot && slot.frame.state === 'assigned') {
        if (slot.refs === 'failed') release(slot, 'prepare_failed');
        else fault(slot, 'disconnect');
      }
    },

    /** frame_ready / frame_error from an authenticated worker; hello is the shell's business */
    onWorkerMessage(w: WorkerId, msg: WorkerMessage) {
      const slot = busy.get(w);
      if (!slot || msg.type === 'hello') return;
      if (msg.job_id !== slot.job.spec.job_id || msg.k !== slot.frame.k || slot.frame.state !== 'assigned') return;
      if (slot.refs === 'failed') return release(slot, 'prepare_failed'); // the answer of a dropped attempt: never checked or paid
      if (msg.type === 'frame_error') {
        log(`worker ${w} failed frame ${msg.k}: ${msg.error}`);
        return fault(slot, 'worker_error');
      }
      if (slot.ready) return;
      slot.ready = true;
      guarded(slot, 'port_failed', () => receive(slot, msg));
    },

    /** true while a frame of the job is being paid or verified (a cancelled or failed job can still gain events then) */
    settling(job_id: string): boolean {
      for (const slot of busy.values()) if (slot.job.spec.job_id === job_id && (slot.paying || slot.frame.state === 'paid')) return true;
      return false;
    },

    /** an attempt by its payment hash (for blob and refs by `?h=`) */
    attempt(job_id: string, payment_hash: Hex): AttemptView | undefined {
      for (const f of jobs.get(job_id)?.frames ?? [])
        for (const a of f.attempts) if (a.payment_hash === payment_hash) return view(a);
      return undefined;
    },

    /** the latest attempt of frame k (no `?h=`) */
    latestAttempt(job_id: string, k: number): AttemptView | undefined {
      const a = jobs.get(job_id)?.frames[k]?.attempts.at(-1);
      return a && view(a);
    },

    /** whole history, then live events, in order; returns unsubscribe */
    subscribe(job_id: string, fn: (e: JobEvent) => void): (() => void) | undefined {
      const job = jobs.get(job_id);
      if (!job) return undefined;
      for (const e of job.events) fn(e);
      job.subs.add(fn);
      return () => void job.subs.delete(fn);
    },

    history: (job_id: string): JobEvent[] => [...(jobs.get(job_id)?.events ?? [])],

    /**
     * true while any job is not in a final status (queued, running, paused) or a worker still holds a frame (one of an
     * ended job in payment or verification, see `settling`): the rebalance timer starts a pass only when this is false
     */
    hasActiveJob: () => busy.size > 0 || [...jobs.values()].some((j) => j.status === 'queued' || j.status === 'running' || j.status === 'paused'),

    /** for events produced outside the core (balances) */
    publish(job_id: string, draft: Draft) {
      const job = jobs.get(job_id);
      if (job) emit(job, draft);
    },
  };
}

export type Coordinator = ReturnType<typeof createCoordinator>;
