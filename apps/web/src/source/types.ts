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
const PAYMENT_HASH_RE = /^0x[0-9a-f]{64}$/;
export function checkHash(h: string): string {
  if (!PAYMENT_HASH_RE.test(h)) throw new Error('bad payment_hash');
  return h;
}

export type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

/** Срок запроса blob/refs: blob до ~1 МБ по медленной сети должен успеть. */
export const SOURCE_TIMEOUT_MS = 30_000;
/** Срок коротких запросов к coordinator (/api/network, JobInfo). */
export const INFO_TIMEOUT_MS = 8000;

/** Единственная обёртка «запрос со сроком» на весь web: по истечении сигнал прерывается, ошибка — `request timed out`. Отсчёт на setTimeout (фейковые таймеры в тестах). */
export async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => ((timedOut = true), ac.abort()), ms);
  try {
    return await run(ac.signal);
  } catch (e) {
    throw timedOut ? new Error('request timed out') : e;
  } finally {
    clearTimeout(timer);
  }
}

export async function ok(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(`${res.url || 'request'}: HTTP ${res.status}`);
  return res;
}
