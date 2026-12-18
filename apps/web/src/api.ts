import { SOURCE_TIMEOUT_MS, TIMEOUT_MESSAGE, withTimeout } from './source/types.ts';
import { DEFAULT_JOB_FRAMES, MAX_BLEND_BYTES, type ApiError, type CreateJobRequest, type CreateJobResponse, type DemoSceneId } from '@framemesh/protocol';

/** "25 MB" derived from MAX_BLEND_BYTES, so the text always matches the limit. */
export const MAX_BLEND_MB = MAX_BLEND_BYTES / 1024 / 1024;
const BLEND_LIMIT_TEXT = `File is larger than ${MAX_BLEND_MB} MB.`;

/** Timeout for a FormData POST: only for a coordinator that never answers; the coordinator itself aborts a slow upload after 60 s. */
export const UPLOAD_TIMEOUT_MS = 300_000;
/** Timeout for POST /api/jobs/:id/anchor: the reply waits behind the previous anchor (a commit takes ~102 s on Pudge); 300 s = the coordinator's L1_POLL_LIMIT_MS. */
export const ANCHOR_TIMEOUT_MS = 300_000;

/** POST /api/jobs body for a demo scene. */
export const sceneBody = (sceneId: DemoSceneId): CreateJobRequest => ({ scene_id: sceneId, frames: DEFAULT_JOB_FRAMES });

/** Multipart for a .blend: fields `blend` and `frames`. */
export function uploadBody(file: Blob): FormData {
  const body = new FormData();
  body.set('blend', file);
  body.set('frames', String(DEFAULT_JOB_FRAMES));
  return body;
}

/** null if the file is acceptable, otherwise the error text. On error no request is sent. */
export function validateBlend(file: { name: string; size: number }): string | null {
  if (!file.name.toLowerCase().endsWith('.blend')) return 'Only .blend files are supported.';
  if (file.size > MAX_BLEND_BYTES) return BLEND_LIMIT_TEXT;
  return null;
}

/** HTTP response error: `status` is for callers that care about the code (e.g. 404 from a disabled route). */
export class HttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** 404 from the coordinator (HttpError): the job or route does not exist. A dropped connection, timeout or 5xx is not. */
export const isNotFound = (e: unknown) => e instanceof HttpError && e.status === 404;

/** Single request helper: object -> JSON, FormData -> multipart. API errors (ApiError.error), 429 and network failures -> Error with readable text. */
async function send<T>(method: 'GET' | 'POST', path: string, body?: object | FormData, signal?: AbortSignal): Promise<T> {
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
    if (res.status === 413) throw new HttpError(BLEND_LIMIT_TEXT, 413);
    throw new HttpError(data?.error ?? `Request failed (HTTP ${res.status}).`, res.status);
  }
  return data as T;
}

/** POST with a timeout and no retry (the server may have executed it): on timeout the text says "check the status", not "no connection". */
async function post<T>(path: string, body: object | FormData | undefined, timeoutMs: number): Promise<T> {
  try {
    return await withTimeout(timeoutMs, (signal) => send<T>('POST', path, body, signal));
  } catch (e) {
    if (e instanceof Error && e.message === TIMEOUT_MESSAGE) throw new Error('No answer from the coordinator. Check the job status before trying again.', { cause: e });
    throw e;
  }
}

/** Timeout: UPLOAD_TIMEOUT_MS for FormData, otherwise SOURCE_TIMEOUT_MS; `timeoutMs` overrides it. */
export const postJson = <T>(path: string, body?: object | FormData, timeoutMs = body instanceof FormData ? UPLOAD_TIMEOUT_MS : SOURCE_TIMEOUT_MS) => post<T>(path, body, timeoutMs);
export const getJson = <T>(path: string, signal?: AbortSignal) => send<T>('GET', path, undefined, signal);

export async function createJob(body: object | FormData): Promise<CreateJobResponse> {
  const r = await postJson<CreateJobResponse | null>('/api/jobs', body);
  if (!r?.job_id) throw new Error('Unexpected response from the coordinator.');
  return r;
}

/** Explorer link for a tx; null if the template is not https or the tx is not hex (the hash is then shown as text). */
export function explorerTxUrl(template: string, tx: string): string | null {
  if (!/^0x[0-9a-f]+$/.test(tx)) return null;
  try {
    if (new URL(template).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return template.replace('{tx}', () => tx);
}
