import type { FrameRefs, JobEvent, NetworkInfo } from '@framemesh/protocol';
import type { FetchFn, JobSource } from './types.ts';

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

async function ok(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(`${res.url || 'request'}: HTTP ${res.status}`);
  return res;
}

export function createLiveSource(o: LiveOptions): JobSource {
  const { jobId, fetch } = o;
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
          try {
            onEvent(JSON.parse(String(ev.data)) as JobEvent);
          } catch (e) {
            onError?.(e as Error);
          }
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
    // ponytail: API отдаёт только актуальный blob кадра k; payment_hash не используется
    async blob(k) {
      const res = await ok(await fetch(`/api/frames/${jobId}/${k}`));
      return new Uint8Array(await res.arrayBuffer());
    },
    async refs(k) {
      const res = await fetch(`/api/jobs/${jobId}/refs/${k}`);
      if (res.status === 404) return null;
      return (await (await ok(res)).json()) as FrameRefs;
    },
    async network() {
      return (await (await ok(await fetch('/api/network'))).json()) as NetworkInfo;
    },
  };
}
