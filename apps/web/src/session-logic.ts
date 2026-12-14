import { JOB_ID_RE } from '@framemesh/protocol';
import { HttpError } from './api.ts';

export type Mode = 'live' | 'replay';

export interface SessionQuery {
  mode: Mode;
  /** ?run= (только Replay) */
  run: string | null;
  /** ?job= (только Live); не по JOB_ID_RE (`..`, `a/b`) — null: иначе уводит запросы из /api/jobs/ */
  jobId: string | null;
  /** ?job= заданный, но не по JOB_ID_RE (для текста ошибки) */
  badJob: string | null;
  /** ?speed= (только Replay): 0.1…100, по умолчанию 1 */
  speed: number;
}

/** Пауза перед повтором /api/network после попытки n (с 0): 5, 10, 20 с, потолок 30 с. */
export const networkRetryMs = (attempt: number) => Math.min(5000 * 2 ** attempt, 30000);

export function parseSessionQuery(search: string): SessionQuery {
  const q = new URLSearchParams(search);
  const job = q.get('job');
  const n = Number(q.get('speed') || 1);
  const speed = Number.isFinite(n) ? Math.min(100, Math.max(0.1, n)) : 1;
  return { mode: q.get('mode') === 'replay' ? 'replay' : 'live', run: q.get('run') || null, jobId: job && JOB_ID_RE.test(job) ? job : null, badJob: job && !JOB_ID_RE.test(job) ? job : null, speed };
}

/** run из ?run=, иначе default из /replay/index.json; null — выбрать нечего или имя не по JOB_ID_RE (иначе `..` уводит запрос из /replay/). */
export function resolveRun(run: string | null, index: { default?: unknown } | null): string | null {
  const name = run || index?.default;
  return typeof name === 'string' && JOB_ID_RE.test(name) ? name : null;
}

/** Мета джоба (JobInfo / manifest) годится, только если она загружена для текущего джоба: после смены джоба чужая мета не показывается. */
export function metaFor<T extends { jobId: string | null }>(meta: T | null, jobId: string | null): T | null {
  return meta && meta.jobId === jobId ? meta : null;
}

/** what: `recording name` (?run=) или `job id` (?job=) */
export const badIdMessage = (what: 'recording name' | 'job id', name: string) => `Invalid ${what} "${name}": use letters, digits, - and _ (up to 64 characters)`;

export const jobNotFoundMessage = 'Job not found: it may have been forgotten after a stand restart. Start a new job.';

/** Ответ coordinator-а «такого джоба нет» (404 на GET /api/jobs/:id); обрыв, таймаут, 5xx — не он: там повтор и offline-значок как раньше. */
export const isJobNotFound = (e: unknown) => e instanceof HttpError && e.status === 404;

export const replayBase = (run: string) => `/replay/${encodeURIComponent(run)}`;

/** Новая query-строка с ?job=<id> (null — убрать), остальные параметры сохраняются. */
export function withJob(search: string, jobId: string | null): string {
  const q = new URLSearchParams(search);
  if (jobId) q.set('job', jobId);
  else q.delete('job');
  const s = q.toString();
  return s ? `?${s}` : '';
}
