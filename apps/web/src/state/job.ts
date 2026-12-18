import type { CbReason, CircuitBreakerEvent, Hex, JobStatus, Shannons, Verdict, WorkerId } from '@framemesh/protocol';
import type { SourceEvent } from '../source/types.ts';

/** One render attempt of a frame; after circuit_breaker the frame goes to another worker as a new attempt. */
export interface Attempt {
  worker: WorkerId;
  assigned_ts: number;
  /** attempt key (after frame_encrypted) */
  payment_hash?: Hex;
  /** ts of frame_encrypted: the worker finished rendering and uploaded the ciphertext */
  encrypted_ts?: number;
  invoice?: string;
  nonce?: Hex;
  aad?: string;
  preimage?: Hex;
  fee?: Shannons;
  payment_ms?: number;
  verdict?: Verdict;
  ssim?: number | null;
  tile_score?: number | null;
  laplace_ratio?: number | null;
  verify_ms?: number;
  cb?: { reason: CbReason; loss: Shannons };
  /** ts of frame_paid / frame_verified / circuit_breaker events (ms since epoch): Log row times */
  paid_ts?: number;
  verified_ts?: number;
  cb_ts?: number;
}

export interface Balances {
  artist: Shannons;
  hub: Shannons;
  workers: Record<WorkerId, Shannons>;
}

export interface JobView {
  status: JobStatus | null;
  position?: number;
  eta_s?: number;
  /** k → attempts in order; the last one is current */
  frames: Record<number, Attempt[]>;
  /** first and last balances event */
  initialBalances: Balances | null;
  balances: Balances | null;
  breakers: CircuitBreakerEvent[];
  done: boolean;
  /** ts of the first `job_state running` in the received history (if truncated, this may be a resume after pause); null if there was no such event */
  started_ts: number | null;
  /** ts of the last `job_state`: for a finished job, the moment it finished */
  status_ts: number | null;
}

export const initialJobView: JobView = {
  status: null,
  frames: {},
  initialBalances: null,
  balances: null,
  breakers: [],
  done: false,
  started_ts: null,
  status_ts: null,
};

function patchLast(view: JobView, k: number, patch: (a: Attempt) => Attempt, worker?: WorkerId): JobView {
  const list = view.frames[k] ?? [];
  let i = list.length - 1;
  if (worker) while (i >= 0 && list[i]!.worker !== worker) i--;
  if (i < 0) return view; // event without an attempt (truncated history): ignored
  const next = list.slice();
  next[i] = patch(list[i]!);
  return { ...view, frames: { ...view.frames, [k]: next } };
}

export function jobReducer(view: JobView, e: SourceEvent): JobView {
  switch (e.type) {
    case 'reset':
      return initialJobView;
    case 'job_info': // JobInfo state applies until the job has events: a WS event wins
      return view.status === null ? { ...view, status: e.status, position: e.position, eta_s: e.eta_s } : view;
    case 'job_state':
      return {
        ...view,
        status: e.status,
        position: e.position,
        eta_s: e.eta_s,
        started_ts: view.started_ts ?? (e.status === 'running' ? e.ts : null),
        status_ts: e.ts,
      };
    case 'frame_assigned': {
      const list = view.frames[e.k] ?? [];
      const last = list[list.length - 1];
      // An attempt with a trace (ciphertext, verdict, CB) stays; a failure before frame_encrypted is not visible in JobEvent,
      // so such an attempt (frame returned to the queue) is replaced by the new one.
      const bare = last && !last.payment_hash && !last.cb && !last.verdict;
      const next = [...(bare ? list.slice(0, -1) : list), { worker: e.worker, assigned_ts: e.ts }];
      return { ...view, frames: { ...view.frames, [e.k]: next } };
    }
    case 'frame_encrypted':
      return patchLast(
        view,
        e.k,
        (a) => ({ ...a, invoice: e.invoice, payment_hash: e.payment_hash, nonce: e.nonce, aad: e.aad, encrypted_ts: e.ts }),
        e.worker,
      );
    case 'frame_paid':
      return patchLast(view, e.k, (a) => ({ ...a, preimage: e.preimage, fee: e.fee, payment_ms: e.payment_ms, paid_ts: e.ts }));
    case 'frame_verified':
      return patchLast(view, e.k, (a) => ({
        ...a,
        verdict: e.verdict,
        verified_ts: e.ts,
        ssim: e.ssim,
        tile_score: e.tile_score,
        laplace_ratio: e.laplace_ratio,
        verify_ms: e.verify_ms,
      }));
    case 'circuit_breaker':
      return {
        ...patchLast(view, e.k, (a) => ({ ...a, cb: { reason: e.reason, loss: e.loss }, cb_ts: e.ts }), e.worker),
        breakers: [...view.breakers, e],
      };
    case 'balances': {
      const b = { artist: e.artist, hub: e.hub, workers: e.workers };
      return { ...view, initialBalances: view.initialBalances ?? b, balances: b };
    }
    case 'job_done':
      return { ...view, done: true };
    default:
      return view; // unknown type from a newer server version
  }
}
