import type { FrameRefs, JobEvent, JobStatus } from '@framemesh/protocol';

/** `reset` — история начинается заново (подключение/переподключение WS, старт Replay): редьюсер сбрасывается. */
export type SourceEvent = JobEvent | { type: 'reset' } | { type: 'job_info'; status: JobStatus; position?: number; eta_s?: number };

/** Один интерфейс для Live и Replay (ADR-0007). */
export interface JobSource {
  /** Возвращает функцию отписки. onError — сбой загрузки записи Replay. */
  subscribe(onEvent: (e: SourceEvent) => void, onError?: (err: Error) => void): () => void;
  /** ct‖tag кадра k. Live отдаёт актуальную попытку, Replay — blobs/<payment_hash>.bin. */
  blob(k: number, payment_hash: string): Promise<Uint8Array>;
  /** null — эталона ещё нет (404). */
  refs(k: number, payment_hash: string): Promise<FrameRefs | null>;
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
/** Пауза перед единственным повтором JobInfo после сбоя. */
export const INFO_RETRY_MS = 5000;

/** Одновременных запросов blob/refs на источник: кадры приходят пачкой, срок каждого запроса считается от его старта, не от постановки в очередь. */
export const MAX_CONCURRENT_REQUESTS = 4;

/** Запрос прерван отпиской источника (смена джоба или записи): не ошибка загрузки, её нигде не показывают. */
export class AbortedError extends Error {
  constructor() {
    super('request aborted');
  }
}

/** Текст ошибки срока из withTimeout. */
export const TIMEOUT_MESSAGE = 'request timed out';

/** Единственная обёртка «запрос со сроком» на весь web: по истечении промис отклоняется `request timed out` (даже если run сигнал игнорирует), потом сигнал прерывается. `parent` — общая отмена источника: AbortedError. Отсчёт на setTimeout (фейковые таймеры в тестах). */
export async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> {
  if (parent?.aborted) throw new AbortedError();
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParent: (() => void) | undefined;
  const expired = new Promise<never>((_, reject) => {
    // сначала отклонение, потом abort: run, отклоняющийся на abort синхронно, не должен выиграть гонку своей ошибкой
    timer = setTimeout(() => (reject(new Error(TIMEOUT_MESSAGE)), ac.abort()), ms);
    onParent = () => (reject(new AbortedError()), ac.abort());
    parent?.addEventListener('abort', onParent);
  });
  try {
    return await Promise.race([run(ac.signal), expired]); // race подписан на оба: проигравший не даст unhandled rejection
  } finally {
    clearTimeout(timer);
    if (onParent) parent?.removeEventListener('abort', onParent);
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
  if (!res.ok) throw new Error(`${res.url ? new URL(res.url).pathname : 'request'}: HTTP ${res.status}`);
  return res;
}
