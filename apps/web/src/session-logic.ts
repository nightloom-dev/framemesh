export type Mode = 'live' | 'replay';

export interface SessionQuery {
  mode: Mode;
  /** ?run= (только Replay) */
  run: string | null;
  /** ?job= (только Live) */
  jobId: string | null;
}

export function parseSessionQuery(search: string): SessionQuery {
  const q = new URLSearchParams(search);
  return { mode: q.get('mode') === 'replay' ? 'replay' : 'live', run: q.get('run') || null, jobId: q.get('job') || null };
}

/** run из ?run=, иначе default из /replay/index.json; null — выбрать нечего. */
export function resolveRun(run: string | null, index: { default?: unknown } | null): string | null {
  if (run) return run;
  return typeof index?.default === 'string' && index.default ? index.default : null;
}

export const replayBase = (run: string) => `/replay/${encodeURIComponent(run)}`;

/** Новая query-строка с ?job=<id> (null — убрать), остальные параметры сохраняются. */
export function withJob(search: string, jobId: string | null): string {
  const q = new URLSearchParams(search);
  if (jobId) q.set('job', jobId);
  else q.delete('job');
  const s = q.toString();
  return s ? `?${s}` : '';
}
