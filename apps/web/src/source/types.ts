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

/** Одновременных запросов blob/refs на источник: кадры приходят пачкой, срок каждого запроса считается от его старта, не от постановки в очередь. */
export const MAX_CONCURRENT_REQUESTS = 4;

/** Единственная обёртка «запрос со сроком» на весь web: по истечении сигнал прерывается, промис отклоняется `request timed out` (даже если run сигнал игнорирует). Отсчёт на setTimeout (фейковые таймеры в тестах). */
export async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => (ac.abort(), reject(new Error('request timed out'))), ms);
  });
  try {
    return await Promise.race([run(ac.signal), expired]); // race подписан на оба: проигравший не даст unhandled rejection
  } finally {
    clearTimeout(timer);
  }
}

/** Семафор: не больше `max` задач одновременно, FIFO; слот освобождается и при ошибке. Ждать в очереди можно сколько угодно: каждая задача ограничена своим сроком. */
export function createLimiter(max = MAX_CONCURRENT_REQUESTS) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) active++;
    else await new Promise<void>((r) => waiting.push(r)); // слот передаётся из finally выпускающего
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
  if (!res.ok) throw new Error(`${res.url || 'request'}: HTTP ${res.status}`);
  return res;
}
