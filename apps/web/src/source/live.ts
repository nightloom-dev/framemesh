import type { FrameRefs, JobEvent, NetworkInfo } from '@framemesh/protocol';
import { checkHash, ok, type FetchFn, type JobSource } from './types.ts';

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
      const res = await ok(await fetch(`/api/frames/${jobId}/${k}?h=${checkHash(payment_hash)}`));
      return new Uint8Array(await res.arrayBuffer());
    },
    async refs(k, payment_hash) {
      const res = await fetch(`/api/jobs/${jobId}/refs/${k}?h=${checkHash(payment_hash)}`);
      if (res.status === 404) return null;
      return (await (await ok(res)).json()) as FrameRefs;
    },
    async network() {
      return (await (await ok(await fetch('/api/network'))).json()) as NetworkInfo;
    },
  };
}
