import { postJson } from '../api.ts';
import type { JobStatus } from '@framemesh/protocol';
import { shortHex } from '../format.ts';

export type JobAction = 'pause' | 'resume' | 'cancel';

const BY_STATUS: Partial<Record<JobStatus, JobAction[]>> = {
  queued: ['cancel'],
  running: ['pause', 'cancel'],
  paused: ['resume', 'cancel'],
};

/** Какие действия доступны в статусе; null (статус неизвестен) и финальные — никаких. */
export function availableActions(status: JobStatus | null): JobAction[] {
  return (status && BY_STATUS[status]) || [];
}

/** Джоб завершён (done, cancelled, failed): статус известен и действий нет. */
export const isFinished = (status: JobStatus | null): boolean => status !== null && availableActions(status).length === 0;

/** POST /api/jobs/:id/<action>; ошибка API — исключение с её текстом. */
export async function postJobAction(jobId: string, action: JobAction): Promise<void> {
  await postJson(`/api/jobs/${encodeURIComponent(jobId)}/${action}`);
}

/** Скорости Replay в шапке (`?speed=`). */
export const REPLAY_SPEEDS = [1, 5, 20] as const;

/** Заголовок страницы джоба: «Render <короткий id>» или «Recorded run <run>». */
export function jobTitle(mode: 'live' | 'replay', jobId: string | null, run: string | null): string {
  if (mode === 'live') return jobId ? `Render ${shortHex(jobId, 8, 4)}` : 'Render';
  return run ? `Recorded run ${run}` : 'Recorded run';
}

export type PageState = 'job' | 'queued' | 'error' | 'offline';

/**
 * Одно состояние страницы вместо выключенных панелей. Пока событий джоба нет: ошибка (джоб не найден, негодный id,
 * сбой Replay) — `error`, но Live при недоступном стенде — `offline`; очередь — `queued` (шапка остаётся).
 * Live без годного id — всегда `error`. Есть события — `job`, ошибка при этом показывается строкой над областями.
 */
export function pageState(p: { mode: 'live' | 'replay'; status: JobStatus | null; error: string | null; jobNotFound: boolean; networkDown: boolean; jobId: string | null }): PageState {
  if (p.mode === 'live' && !p.jobId) return 'error'; // негодный id: запрос не уходит при любом стенде
  if (p.status === null) {
    const offline = p.mode === 'live' && p.networkDown && !p.jobNotFound;
    if (p.error && !offline) return 'error';
    if (offline) return 'offline';
  }
  return p.status === 'queued' ? 'queued' : 'job';
}
