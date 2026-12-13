import { DEFAULT_JOB_FRAMES, type CreateJobRequest, type CreateJobResponse, type DemoSceneId } from '@framemesh/protocol';

export const MAX_BLEND_BYTES = 25 * 1024 * 1024;

export type FetchLike = (url: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

/** Тело POST /api/jobs для демо-сцены. */
export function sceneRequest(sceneId: DemoSceneId): RequestInit {
  const body: CreateJobRequest = { scene_id: sceneId, frames: DEFAULT_JOB_FRAMES };
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

/** Multipart для .blend: поле `blend`, `frames`. */
export function uploadRequest(file: Blob): RequestInit {
  const body = new FormData();
  body.set('blend', file);
  body.set('frames', String(DEFAULT_JOB_FRAMES));
  return { method: 'POST', body };
}

/** null, если файл годится; иначе текст ошибки. Запрос при ошибке не отправляется. */
export function validateBlend(file: { name: string; size: number }): string | null {
  if (!file.name.toLowerCase().endsWith('.blend')) return 'Only .blend files are supported.';
  if (file.size > MAX_BLEND_BYTES) return 'File is larger than 25 MB.';
  return null;
}

/** POST /api/jobs; ошибки API и сети -> Error с читаемым текстом. */
export async function createJob(fetchFn: FetchLike, init: RequestInit): Promise<CreateJobResponse> {
  let res;
  try {
    res = await fetchFn('/api/jobs', init);
  } catch {
    throw new Error('Cannot reach the coordinator. Check your connection and try again.');
  }
  const data = (await res.json().catch(() => null)) as (Partial<CreateJobResponse> & { error?: string }) | null;
  if (!res.ok) {
    if (res.status === 429) throw new Error('Too many requests. Wait a moment and try again.');
    throw new Error(data?.error ?? `Request failed (HTTP ${res.status}).`);
  }
  if (!data?.job_id) throw new Error('Unexpected response from the coordinator.');
  return data as CreateJobResponse;
}

export const explorerTxUrl = (template: string, tx: string): string => template.replace('{tx}', tx);
