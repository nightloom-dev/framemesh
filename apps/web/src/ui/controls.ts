import { postJson } from '../api.ts';
import type { JobStatus } from '@framemesh/protocol';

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

/** POST /api/jobs/:id/<action>; ошибка API — исключение с её текстом. */
export async function postJobAction(jobId: string, action: JobAction): Promise<void> {
  await postJson(`/api/jobs/${encodeURIComponent(jobId)}/${action}`);
}
