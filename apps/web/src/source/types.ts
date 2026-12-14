import type { FrameRefs, JobEvent, NetworkInfo } from '@framemesh/protocol';

/** `reset` — история начинается заново (подключение/переподключение WS, старт Replay): редьюсер сбрасывается. */
export type SourceEvent = JobEvent | { type: 'reset' };

/** Один интерфейс для Live и Replay (ADR-0007). */
export interface JobSource {
  /** Возвращает функцию отписки. onError — сбой загрузки записи Replay. */
  subscribe(onEvent: (e: SourceEvent) => void, onError?: (err: Error) => void): () => void;
  /** ct‖tag кадра k. Live отдаёт актуальную попытку, Replay — blobs/<payment_hash>.bin. */
  blob(k: number, payment_hash: string): Promise<Uint8Array>;
  /** null — эталона ещё нет (404). */
  refs(k: number, payment_hash: string): Promise<FrameRefs | null>;
  network(): Promise<NetworkInfo>;
}

/** Формат payment_hash (Hex из protocol, 32 байта): значение приходит из события и попадает в URL — проверка до запроса. */
export const PAYMENT_HASH_RE = /^0x[0-9a-f]{64}$/;
export function checkHash(h: string): string {
  if (!PAYMENT_HASH_RE.test(h)) throw new Error('bad payment_hash');
  return h;
}

export type FetchFn = (url: string) => Promise<Response>;

export async function ok(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(`${res.url || 'request'}: HTTP ${res.status}`);
  return res;
}
