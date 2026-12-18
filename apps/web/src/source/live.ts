import type { FrameRefs, JobEvent, JobInfo } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { INFO_RETRY_MS, INFO_TIMEOUT_MS, createLimiter, SOURCE_TIMEOUT_MS, checkHash, ok, withTimeout, type FetchFn, type JobSource, type SourceEvent } from './types.ts';

/** The subset of WebSocket the source needs. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  close(): void;
}

export interface LiveOptions {
  jobId: string;
  /** path like `/ws/jobs/:id`; the caller adds scheme and host */
  createSocket: (path: string) => SocketLike;
  fetch: FetchFn;
  reconnectMs?: number;
}

export function createLiveSource(o: LiveOptions): JobSource {
  const { fetch } = o;
  const limit = createLimiter();
  const ac = new AbortController(); // unsubscribe aborts the source's requests: in flight and queued
  const jobId = encodeURIComponent(o.jobId); // consistent with ui/*: the id in the path is always encoded
  return {
    subscribe(onEvent, onError) {
      let sock: SocketLike | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      const connect = () => {
        const s = o.createSocket(`/ws/jobs/${jobId}`);
        sock = s;
        // the server sends the full history on connect, so the reducer starts from scratch
        s.onopen = () => onEvent({ type: 'reset' });
        s.onmessage = (ev) => {
          let event: JobEvent;
          try {
            event = JSON.parse(String(ev.data)) as JobEvent;
          } catch (e) {
            onError?.(e as Error);
            return;
          }
          onEvent(event);
        };
        s.onclose = () => {
          if (!stopped) timer = setTimeout(connect, o.reconnectMs ?? 1000);
        };
      };
      connect();
      return () => {
        ac.abort();
        stopped = true;
        clearTimeout(timer);
        if (sock) sock.onclose = null;
        sock?.close();
      };
    },
    async blob(k, payment_hash) {
      const url = `/api/frames/${jobId}/${k}?h=${checkHash(payment_hash)}`;
      return limit(() => withTimeout(SOURCE_TIMEOUT_MS, async (signal) => new Uint8Array(await (await ok(await fetch(url, { signal }))).arrayBuffer()), ac.signal));
    },
    async refs(k, payment_hash) {
      const url = `/api/jobs/${jobId}/refs/${k}?h=${checkHash(payment_hash)}`;
      return limit(() => withTimeout(SOURCE_TIMEOUT_MS, async (signal) => {
        const res = await fetch(url, { signal });
        if (res.status === 404) return null;
        return (await (await ok(res)).json()) as FrameRefs;
      }, ac.signal));
    },
  };
}

export interface WatchHandlers {
  onEvent(e: SourceEvent): void;
  onError(e: Error): void;
  onInfo(i: JobInfo): void;
  /** coordinator answered 404 to JobInfo: no such job, the subscription is already closed (otherwise WS would reconnect forever) */
  onNotFound(): void;
}

/** WS subscription + JobInfo request. 404 -> unsubscribe and onNotFound; any other failure (timeout, network, 5xx) gets one retry after INFO_RETRY_MS, then silence (the frame count is derived from events), WS stays up. Returns the unsubscribe. */
export function watchLive(src: JobSource, getInfo: (signal: AbortSignal) => Promise<JobInfo | null>, h: WatchHandlers): () => void {
  let cancelled = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const unsub = src.subscribe(h.onEvent, h.onError);
  const ac = new AbortController(); // unsubscribe also aborts a pending JobInfo
  const load = (again: boolean) =>
    withTimeout(INFO_TIMEOUT_MS, getInfo, ac.signal).then(
      (i) => !cancelled && i && h.onInfo(i),
      (e) => {
        if (cancelled) return;
        if (isNotFound(e)) {
          unsub();
          h.onNotFound();
        } else if (again) retry = setTimeout(() => load(false), INFO_RETRY_MS);
      },
    );
  void load(true);
  return () => {
    cancelled = true;
    ac.abort();
    clearTimeout(retry);
    unsub();
  };
}
