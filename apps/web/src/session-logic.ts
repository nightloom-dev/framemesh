import { JOB_ID_RE } from '@framemesh/protocol';

export type Mode = 'live' | 'replay';

/** Delay before retrying /api/network after attempt n (from 0): 5, 10, 20 s, capped at 30 s. */
export const networkRetryMs = (attempt: number) => Math.min(5000 * 2 ** attempt, 30000);

/** ?speed= (Replay only): 0.1…100, default 1, garbage -> 1. */
export function parseSpeed(search: string): number {
  const n = Number(new URLSearchParams(search).get('speed') || 1);
  return Number.isFinite(n) ? Math.min(100, Math.max(0.1, n)) : 1;
}

/** run from ?run=, else default from /replay/index.json; null if there is nothing to pick or the name fails JOB_ID_RE (otherwise `..` would take the request out of /replay/). */
export function resolveRun(run: string | null, index: { default?: unknown } | null): string | null {
  const name = run || index?.default;
  return typeof name === 'string' && JOB_ID_RE.test(name) ? name : null;
}

/** Job meta (JobInfo / manifest) is valid only if loaded for the current job: after a job switch another job's meta is not shown. */
export function metaFor<T extends { jobId: string | null }>(meta: T | null, jobId: string | null): T | null {
  return meta && meta.jobId === jobId ? meta : null;
}

/** what: `recording name` (/app/replay/:run) or `job id` (/app/renders/:id) */
export const badIdMessage = (what: 'recording name' | 'job id', name: string) => `Invalid ${what} "${name}": use letters, digits, - and _ (up to 64 characters)`;

export const jobNotFoundMessage = 'Job not found: it may have been forgotten after a stand restart.';

export const replayBase = (run: string) => `/replay/${encodeURIComponent(run)}`;
