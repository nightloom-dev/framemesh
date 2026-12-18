import { WORKER_IDS, type Shannons, type WorkerId } from '@framemesh/protocol';
import type { JobView } from '../state/job.ts';
import { isFinished } from './controls.ts';
import { CB_REASON_TEXT } from './rogue.ts';

export interface WorkerRow {
  id: WorkerId;
  state: 'works' | 'idle' | 'cut';
  /** in words: "cut off: Wrong AES key", "renders frame 3", "idle" */
  text: string;
  /** frames with a PASS verdict */
  frames: number;
  /** worker's balance gain in the job, shannons; null until balances exist */
  earned: Shannons | null;
}

/** Workers table rows from job events: always W1…W3; a worker cut off by CB is cut (until the job ends). */
export function workerRows(view: Pick<JobView, 'status' | 'frames' | 'breakers' | 'balances' | 'initialBalances'>): WorkerRow[] {
  const attempts = Object.entries(view.frames).flatMap(([k, list]) => list.map((a) => ({ k: Number(k), a })));
  return WORKER_IDS.map((id) => {
    const mine = attempts.filter((x) => x.a.worker === id);
    const cb = view.breakers.findLast((b) => b.worker === id);
    const open = isFinished(view.status) ? undefined : mine.findLast((x) => !x.a.verdict && !x.a.cb);
    const state = cb ? 'cut' : open ? 'works' : 'idle';
    const text = cb ? `cut off: ${CB_REASON_TEXT[cb.reason]}` : open ? `renders frame ${open.k}` : 'idle';
    const earned = view.balances && view.initialBalances ? view.balances.workers[id] - view.initialBalances.workers[id] : null;
    return { id, state, text, frames: mine.filter((x) => x.a.verdict === 'PASS').length, earned };
  });
}
