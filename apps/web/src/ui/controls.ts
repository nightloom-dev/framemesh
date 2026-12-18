import { postJson } from '../api.ts';
import type { JobStatus, Shannons } from '@framemesh/protocol';
import { formatCkb, formatDuration, formatUtcMinute, paymentTotals, shortHex } from '../format.ts';
import type { Attempt, JobView } from '../state/job.ts';
import { framesSeen } from '../verify/logic.ts';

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

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Итоги джоба для строки под заголовком: кадры, воркеры, оплачено (цена + комиссия по оплаченным попыткам).
 * Чего ещё нет — кадров, воркеров, оплат или цены — того нет и в списке. Кадров всего — из джоба, без него по наибольшему k.
 */
export function jobSummary(frames: Record<number, Attempt[]>, totalFrames: number | null, price: Shannons | null): string[] {
  const attempts = Object.values(frames).flat();
  const total = totalFrames ?? framesSeen(frames);
  const workers = new Set(attempts.map((a) => a.worker)).size;
  const paid = paymentTotals(attempts.filter((a) => a.preimage && a.payment_hash), price);
  const parts: string[] = [];
  if (total > 0) parts.push(count(total, 'frame'));
  if (workers > 0) parts.push(count(workers, 'worker'));
  if (paid.frames > 0 && paid.paid != null) parts.push(`${formatCkb(paid.paid)} CKB paid`);
  return parts;
}

/** Строка рендера: оплачено (цена + комиссия по оплаченным попыткам; оплат или цены нет — null) и потеряно на попытках, отсечённых Circuit Breaker. */
export function jobMoney(frames: Record<number, Attempt[]>, price: Shannons | null): { spent: Shannons | null; lost: Shannons } {
  const attempts = Object.values(frames).flat();
  const t = paymentTotals(attempts.filter((a) => a.preimage && a.payment_hash), price);
  return { spent: t.frames > 0 ? t.paid : null, lost: attempts.reduce((sum, a) => sum + (a.cb?.loss ?? 0), 0) };
}

/**
 * Когда джоб запущен и сколько шёл: «started 2026-12-15 05:24Z» и, у завершённого, «took 2 min 53 s»
 * (от первого `running` до последней смены статуса, паузы входят). Запуска в событиях нет — пусто.
 */
export function jobTiming(view: Pick<JobView, 'status' | 'started_ts' | 'status_ts'>): string[] {
  if (view.started_ts === null) return [];
  const parts = [`started ${formatUtcMinute(new Date(view.started_ts).toISOString())}`];
  if (isFinished(view.status) && view.status_ts !== null && view.status_ts >= view.started_ts) parts.push(`took ${formatDuration(view.status_ts - view.started_ts)}`);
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
