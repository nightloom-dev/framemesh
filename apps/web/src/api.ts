import { DEFAULT_JOB_FRAMES, MAX_BLEND_BYTES, type ApiError, type CreateJobRequest, type CreateJobResponse, type DemoSceneId } from '@framemesh/protocol';

/** Тело POST /api/jobs для демо-сцены. */
export const sceneBody = (sceneId: DemoSceneId): CreateJobRequest => ({ scene_id: sceneId, frames: DEFAULT_JOB_FRAMES });

/** Multipart для .blend: поле `blend`, `frames`. */
export function uploadBody(file: Blob): FormData {
  const body = new FormData();
  body.set('blend', file);
  body.set('frames', String(DEFAULT_JOB_FRAMES));
  return body;
}

/** null, если файл годится; иначе текст ошибки. Запрос при ошибке не отправляется. */
export function validateBlend(file: { name: string; size: number }): string | null {
  if (!file.name.toLowerCase().endsWith('.blend')) return 'Only .blend files are supported.';
  if (file.size > MAX_BLEND_BYTES) return 'File is larger than 25 MB.';
  return null;
}

/** Ошибка HTTP-ответа: status — для вызывающих, которым важен код (например 404 у выключенного маршрута). */
export class HttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** 404 от coordinator-а (HttpError): джоба или маршрута нет. Обрыв, таймаут, 5xx — не он. */
export const isNotFound = (e: unknown) => e instanceof HttpError && e.status === 404;

/** Единый запрос: объект -> JSON, FormData -> multipart. Ошибки API (ApiError.error), 429 и сети -> Error с читаемым текстом. */
async function request<T>(method: 'GET' | 'POST', path: string, body?: object | FormData, signal?: AbortSignal): Promise<T> {
  const init: RequestInit = { method, signal };
  if (body instanceof FormData) init.body = body;
  else if (body) Object.assign(init, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new Error('Cannot reach the coordinator. Check your connection and try again.');
  }
  const data = (await res.json().catch(() => null)) as (Partial<ApiError> & Record<string, unknown>) | null;
  if (!res.ok) {
    if (res.status === 429) throw new HttpError('Too many requests. Wait a moment and try again.', 429);
    if (res.status === 413) throw new HttpError('File is larger than 25 MB.', 413);
    throw new HttpError(data?.error ?? `Request failed (HTTP ${res.status}).`, res.status);
  }
  return data as T;
}

export const postJson = <T>(path: string, body?: object | FormData) => request<T>('POST', path, body);
export const getJson = <T>(path: string, signal?: AbortSignal) => request<T>('GET', path, undefined, signal);

export async function createJob(body: object | FormData): Promise<CreateJobResponse> {
  const r = await postJson<CreateJobResponse | null>('/api/jobs', body);
  if (!r?.job_id) throw new Error('Unexpected response from the coordinator.');
  return r;
}

/** Ссылка на tx в Explorer; null, если шаблон не https или tx не hex (тогда хэш показывают текстом). */
export function explorerTxUrl(template: string, tx: string): string | null {
  if (!/^0x[0-9a-f]+$/.test(tx)) return null;
  try {
    if (new URL(template).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return template.replace('{tx}', () => tx);
}
