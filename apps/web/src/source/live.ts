import type { FrameRefs, JobEvent, JobInfo, NetworkInfo } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { INFO_TIMEOUT_MS, createLimiter, SOURCE_TIMEOUT_MS, checkHash, ok, withTimeout, type FetchFn, type JobSource, type SourceEvent } from './types.ts';

/** Минимум от WebSocket, который нужен источнику. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  close(): void;
}

export interface LiveOptions {
  jobId: string;
  /** path вида `/ws/jobs/:id`; вызывающий добавляет схему и хост */
  createSocket: (path: string) => SocketLike;
  fetch: FetchFn;
  reconnectMs?: number;
}

export function createLiveSource(o: LiveOptions): JobSource {
  const { fetch } = o;
  const limit = createLimiter();
  const jobId = encodeURIComponent(o.jobId); // единообразно с ui/*: id в пути всегда закодирован
  return {
    subscribe(onEvent, onError) {
      let sock: SocketLike | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      const connect = () => {
        const s = o.createSocket(`/ws/jobs/${jobId}`);
        sock = s;
        // сервер шлёт всю историю при подключении — редьюсер начинает с нуля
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
        stopped = true;
        clearTimeout(timer);
        if (sock) sock.onclose = null;
        sock?.close();
      };
    },
    async blob(k, payment_hash) {
      const url = `/api/frames/${jobId}/${k}?h=${checkHash(payment_hash)}`;
      return limit(() => withTimeout(SOURCE_TIMEOUT_MS, async (signal) => new Uint8Array(await (await ok(await fetch(url, { signal }))).arrayBuffer())));
    },
    async refs(k, payment_hash) {
      const url = `/api/jobs/${jobId}/refs/${k}?h=${checkHash(payment_hash)}`;
      return limit(() => withTimeout(SOURCE_TIMEOUT_MS, async (signal) => {
        const res = await fetch(url, { signal });
        if (res.status === 404) return null;
        return (await (await ok(res)).json()) as FrameRefs;
      }));
    },
    // молчащий coordinator не должен вешать страницу
    network() {
      return withTimeout(INFO_TIMEOUT_MS, async (signal) => (await (await ok(await fetch('/api/network', { signal }))).json()) as NetworkInfo);
    },
  };
}

export interface WatchHandlers {
  onEvent(e: SourceEvent): void;
  onError(e: Error): void;
  onInfo(i: JobInfo): void;
  /** coordinator ответил 404 на JobInfo: джоба нет, подписка уже закрыта (иначе WS переподключался бы вечно) */
  onNotFound(): void;
}

/** Подписка на WS + один запрос JobInfo. 404 -> отписка и onNotFound; иной сбой JobInfo — молча (число кадров вычислится по событиям), WS живёт. Возвращает отписку. */
export function watchLive(src: JobSource, getInfo: (signal: AbortSignal) => Promise<JobInfo | null>, h: WatchHandlers): () => void {
  let cancelled = false;
  const unsub = src.subscribe(h.onEvent, h.onError);
  withTimeout(INFO_TIMEOUT_MS, getInfo).then(
    (i) => !cancelled && i && h.onInfo(i),
    (e) => {
      if (cancelled || !isNotFound(e)) return;
      unsub();
      h.onNotFound();
    },
  );
  return () => {
    cancelled = true;
    unsub();
  };
}
