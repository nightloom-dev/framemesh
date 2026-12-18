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

/** Actions available in a status; none for null (unknown status) and final statuses. */
export function availableActions(status: JobStatus | null): JobAction[] {
  return (status && BY_STATUS[status]) || [];
}

/** Job is finished (done, cancelled, failed): the status is known and no actions remain. */
export const isFinished = (status: JobStatus | null): boolean => status !== null && availableActions(status).length === 0;

/** POST /api/jobs/:id/<action>; an API error throws with its text. */
export async function postJobAction(jobId: string, action: JobAction): Promise<void> {
  await postJson(`/api/jobs/${encodeURIComponent(jobId)}/${action}`);
}

/** Replay speeds in the header (`?speed=`). */
export const REPLAY_SPEEDS = [1, 5, 20] as const;

/** Readable render name: the scene from browser history ("Neon Fiber Crystal", "Custom .blend"); "Render" with no history entry; "Recording" for a recording. The hash goes next to it as secondary text. */
export function jobTitle(mode: 'live' | 'replay', scene: string | null | undefined): string {
  if (mode === 'replay') return 'Recording';
  return scene ? sceneTitle(scene) : 'Render';
}

/** Render row: paid (price + fee over paid attempts; null without payments or price) and lost on attempts cut off by the Circuit Breaker. */
export function jobMoney(frames: Record<number, Attempt[]>, price: Shannons | null): { spent: Shannons | null; lost: Shannons } {
  const attempts = Object.values(frames).flat();
  const t = paymentTotals(attempts.filter((a) => a.preimage && a.payment_hash), price);
  return { spent: t.frames > 0 ? t.paid : null, lost: attempts.reduce((sum, a) => sum + (a.cb?.loss ?? 0), 0) };
}

/**
 * When the job started and how long it ran: Started "4 min ago" (exact time in `title`) and, once finished, Took "2 min 53 s"
 * (from the first `running` to the last status change, pauses included). Empty when the events have no start.
 */
export function jobTiming(view: Pick<JobView, 'status' | 'started_ts' | 'status_ts'>, now = Date.now()): { label: string; value: string; title?: string }[] {
  if (view.started_ts === null) return [];
  const parts: { label: string; value: string; title?: string }[] = [{ label: 'Started', value: formatRelative(view.started_ts, now), title: formatUtcMinute(new Date(view.started_ts).toISOString()) }];
  if (isFinished(view.status) && view.status_ts !== null && view.status_ts >= view.started_ts) parts.push({ label: 'Took', value: formatDuration(view.status_ts - view.started_ts) });
  return parts;
}

/** How many payment log rows are visible while it is collapsed; a short tail (up to five rows) is not hidden. */
export const PAYMENTS_SHOWN = 10;
const PAYMENTS_TAIL = 5;

/**
 * Row from which the payment log collapses; null means it does not. Finished jobs only: while a job runs,
 * new payments land at the end of the list and must stay visible.
 */
export function paymentsFold(count: number, status: JobStatus | null): number | null {
  return isFinished(status) && count > PAYMENTS_SHOWN + PAYMENTS_TAIL ? PAYMENTS_SHOWN : null;
}

export type PageState = 'job' | 'queued' | 'error' | 'offline';

/**
 * One page state instead of disabled panels. Before any job events: an error (job not found, invalid id,
 * Replay failure) gives `error`, but Live with the stand down gives `offline`; a queue gives `queued` (the header stays).
 * Live without a valid id is always `error`. With events it is `job`, and an error shows as a line above the areas.
 */
export function pageState(p: { mode: 'live' | 'replay'; status: JobStatus | null; error: string | null; jobNotFound: boolean; networkDown: boolean; jobId: string | null }): PageState {
  if (p.mode === 'live' && !p.jobId) return 'error'; // invalid id: no request is sent, whatever the stand state
  if (p.status === null) {
    const offline = p.mode === 'live' && p.networkDown && !p.jobNotFound;
    if (p.error && !offline) return 'error';
    if (offline) return 'offline';
  }
  return p.status === 'queued' ? 'queued' : 'job';
}
