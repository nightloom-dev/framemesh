import { postJson } from '../api.ts';
import type { JobStatus, Shannons } from '@framemesh/protocol';
import { formatDuration, formatRelative, formatUtcMinute, paymentTotals } from '../format.ts';
import { sceneTitle } from '../pages/renders.ts';
import type { Attempt, JobView } from '../state/job.ts';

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

/** Читаемое имя рендера: сцена из истории браузера («Neon Fiber Crystal», «Custom .blend»); записи нет — «Render»; запись — «Recording». Хеш — вторичным текстом рядом. */
export function jobTitle(mode: 'live' | 'replay', scene: string | null | undefined): string {
  if (mode === 'replay') return 'Recording';
  return scene ? sceneTitle(scene) : 'Render';
}

/** Строка рендера: оплачено (цена + комиссия по оплаченным попыткам; оплат или цены нет — null) и потеряно на попытках, отсечённых Circuit Breaker. */
export function jobMoney(frames: Record<number, Attempt[]>, price: Shannons | null): { spent: Shannons | null; lost: Shannons } {
  const attempts = Object.values(frames).flat();
  const t = paymentTotals(attempts.filter((a) => a.preimage && a.payment_hash), price);
  return { spent: t.frames > 0 ? t.paid : null, lost: attempts.reduce((sum, a) => sum + (a.cb?.loss ?? 0), 0) };
}

/**
 * Когда джоб запущен и сколько шёл: Started «4 min ago» (точное время — в `title`) и, у завершённого, Took «2 min 53 s»
 * (от первого `running` до последней смены статуса, паузы входят). Запуска в событиях нет — пусто.
 */
export function jobTiming(view: Pick<JobView, 'status' | 'started_ts' | 'status_ts'>, now = Date.now()): { label: string; value: string; title?: string }[] {
  if (view.started_ts === null) return [];
  const parts: { label: string; value: string; title?: string }[] = [{ label: 'Started', value: formatRelative(view.started_ts, now), title: formatUtcMinute(new Date(view.started_ts).toISOString()) }];
  if (isFinished(view.status) && view.status_ts !== null && view.status_ts >= view.started_ts) parts.push({ label: 'Took', value: formatDuration(view.status_ts - view.started_ts) });
  return parts;
}

/** Сколько строк лога платежей видно, пока он свёрнут; короткий «хвост» (до пяти строк) не прячем. */
export const PAYMENTS_SHOWN = 10;
const PAYMENTS_TAIL = 5;

/**
 * С какой строки лог платежей сворачивается; null — не сворачивается. Только завершённый джоб: пока он идёт,
 * новые оплаты встают в конец списка и должны быть на виду.
 */
export function paymentsFold(count: number, status: JobStatus | null): number | null {
  return isFinished(status) && count > PAYMENTS_SHOWN + PAYMENTS_TAIL ? PAYMENTS_SHOWN : null;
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
