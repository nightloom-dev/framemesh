import { JOB_ID_RE } from '@framemesh/protocol';

export type Mode = 'live' | 'replay';

/** Пауза перед повтором /api/network после попытки n (с 0): 5, 10, 20 с, потолок 30 с. */
export const networkRetryMs = (attempt: number) => Math.min(5000 * 2 ** attempt, 30000);

/** ?speed= (только Replay): 0.1…100, по умолчанию 1, мусор -> 1. */
export function parseSpeed(search: string): number {
  const n = Number(new URLSearchParams(search).get('speed') || 1);
  return Number.isFinite(n) ? Math.min(100, Math.max(0.1, n)) : 1;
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

/** what: `recording name` (/app/replay/:run) или `job id` (/app/renders/:id) */
export const badIdMessage = (what: 'recording name' | 'job id', name: string) => `Invalid ${what} "${name}": use letters, digits, - and _ (up to 64 characters)`;

export const jobNotFoundMessage = 'Job not found: it may have been forgotten after a stand restart.';

export const replayBase = (run: string) => `/replay/${encodeURIComponent(run)}`;
