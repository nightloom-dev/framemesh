import type { FrameRefs, JobEvent, JobStatus } from '@framemesh/protocol';

/** `reset`: history starts over (WS connect/reconnect, Replay start); the reducer resets. */
export type SourceEvent = JobEvent | { type: 'reset' } | { type: 'job_info'; status: JobStatus; position?: number; eta_s?: number };

/** One interface for Live and Replay (ADR-0007). */
export interface JobSource {
  /** Returns the unsubscribe function. onError: a Replay recording failed to load. */
  subscribe(onEvent: (e: SourceEvent) => void, onError?: (err: Error) => void): () => void;
  /** ct‖tag of frame k. Live serves the current attempt, Replay serves blobs/<payment_hash>.bin. */
  blob(k: number, payment_hash: string): Promise<Uint8Array>;
  /** null: no reference render yet (404). */
  refs(k: number, payment_hash: string): Promise<FrameRefs | null>;
}

/** payment_hash format (Hex from protocol, 32 bytes): the value comes from an event and goes into a URL, so it is checked before the request. */
const PAYMENT_HASH_RE = /^0x[0-9a-f]{64}$/;
export function checkHash(h: string): string {
  if (!PAYMENT_HASH_RE.test(h)) throw new Error('bad payment_hash');
  return h;
}

export type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

/** blob/refs request timeout: a blob up to ~1 MB must make it over a slow network. */
export const SOURCE_TIMEOUT_MS = 30_000;
/** Timeout for short coordinator requests (/api/network, JobInfo). */
export const INFO_TIMEOUT_MS = 8000;
/** Delay before the single JobInfo retry after a failure. */
export const INFO_RETRY_MS = 5000;

/** Concurrent blob/refs requests per source: frames arrive in bursts; each request's timeout counts from its start, not from when it was queued. */
export const MAX_CONCURRENT_REQUESTS = 4;

/** Request aborted by the source unsubscribing (job or recording changed): not a load error, never shown. */
export class AbortedError extends Error {
  constructor() {
    super('request aborted');
  }
}

/** Timeout error message from withTimeout. */
export const TIMEOUT_MESSAGE = 'request timed out';

/** The single "request with timeout" wrapper for all of web: on expiry the promise rejects with `request timed out` (even if run ignores the signal), then the signal is aborted. `parent` is the source-wide cancel: AbortedError. Timed with setTimeout (fake timers in tests). */
export async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
  if (parent?.aborted) throw new AbortedError();
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParent: (() => void) | undefined;
  const expired = new Promise<never>((_, reject) => {
    // reject first, then abort: a run that rejects synchronously on abort must not win the race with its own error
    timer = setTimeout(() => (reject(new Error(TIMEOUT_MESSAGE)), ac.abort()), ms);
    onParent = () => (reject(new AbortedError()), ac.abort());
    parent?.addEventListener('abort', onParent);
  });
  try {
    return await Promise.race([run(ac.signal), expired]); // race subscribes to both: the loser cannot cause an unhandled rejection
  } finally {
    clearTimeout(timer);
    if (onParent) parent?.removeEventListener('abort', onParent);
  }
}

/** Semaphore: at most `max` tasks at once, FIFO; the slot is released on error too. Waiting in the queue is unbounded: each task has its own timeout. */
export function createLimiter(max = MAX_CONCURRENT_REQUESTS) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) active++;
    else await new Promise<void>((r) => waiting.push(r)); // the slot is handed over from the releaser's finally
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export async function ok(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(`${res.url ? new URL(res.url).pathname : 'request'}: HTTP ${res.status}`);
  return res;
}
