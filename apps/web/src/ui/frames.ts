import type { Hex, Verdict, WorkerId } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import type { Attempt } from '../state/job.ts';
import { cellState, cellVerdict, type CellState } from '../verify/logic.ts';

/** Группы фильтра «Frames». Paying — ключ ещё в пути или кадр оплачен и ждёт проверки в браузере. */
export type Group = 'verified' | 'rendering' | 'paying' | 'queued' | 'failed';
export const GROUPS: Group[] = ['verified', 'rendering', 'paying', 'queued', 'failed'];
export const GROUP_LABEL: Record<Group, string> = { verified: 'Verified', rendering: 'Rendering', paying: 'Paying', queued: 'Queued', failed: 'Failed' };

export type SlotState = CellState | 'queued';

const GROUP_OF: Record<SlotState, Group> = { assigned: 'rendering', encrypted: 'paying', paid: 'paying', verified: 'verified', failed: 'failed', queued: 'queued' };

/** Кадр сетки: актуальная попытка и состояние; у ещё не назначенного кадра попытки нет. */
export interface Slot {
  k: number;
  attempt?: Attempt;
  past: Attempt[];
  state: SlotState;
  group: Group;
  worker?: WorkerId;
  /** кадр уже уходил другому воркеру */
  retried: boolean;
}

type Check = (h: Hex) => { result?: { verdict: Verdict } } | undefined;

/** Все кадры джоба 0..total-1: пришедшие по событиям и ещё не назначенные (Queued = total − увиденные). */
export function slots(frames: Record<number, Attempt[]>, total: number, check: Check): Slot[] {
  const ks = new Set([...Object.keys(frames).map(Number), ...Array.from({ length: total }, (_, k) => k)]);
  return [...ks]
    .sort((a, b) => a - b)
    .map((k) => {
      const list = frames[k];
      const attempt = list?.at(-1);
      if (!list || !attempt) return { k, past: [], state: 'queued', group: 'queued', retried: false };
      const state = cellState(attempt, attempt.preimage && attempt.payment_hash ? check(attempt.payment_hash)?.result?.verdict : undefined);
      return { k, attempt, past: list.slice(0, -1), state, group: GROUP_OF[state], worker: attempt.worker, retried: list.length > 1 };
    });
}

export interface Filter {
  group: Group | null;
  worker: WorkerId | null;
}

/** Фильтры сочетаются; у ещё не назначенного кадра воркера нет — под фильтром воркера он скрыт. */
export const applyFilter = (all: Slot[], f: Filter): Slot[] => all.filter((s) => (f.group === null || s.group === f.group) && (f.worker === null || s.worker === f.worker));

export const groupCounts = (all: Slot[]): Record<Group, number> => {
  const n: Record<Group, number> = { verified: 0, rendering: 0, paying: 0, queued: 0, failed: 0 };
  for (const s of all) n[s.group]++;
  return n;
};

/** Последний пришедший кадр: самая поздняя попытка с шифротекстом (payment_hash) по assigned_ts; пришедших нет — последний назначенный. */
export function latestK(all: Slot[]): number | null {
  const pick = (ok: (a: Attempt) => boolean) => {
    let best: Slot | null = null;
    for (const s of all) if (s.attempt && ok(s.attempt) && (!best || s.attempt.assigned_ts >= best.attempt!.assigned_ts)) best = s;
    return best ? best.k : null;
  };
  return pick((a) => !!a.payment_hash) ?? pick(() => true);
}

const FAIL_TITLE: Record<string, string> = { SSIM_FAIL: 'Wrong image', TILE_FAIL: 'Upscaled frame', GCM_AUTH_FAIL: 'Wrong key' };

/** Плашка на крупном кадре: чип состояния и пояснение словами (коды провалов — только в Inspector и Log). */
export function plate(s: Slot, browser?: Verdict): { chip: string; title: string; sub: string } {
  const by = s.worker ? workerLabel(s.worker) : '';
  switch (s.state) {
    case 'queued': return { chip: 'Queued', title: 'Waiting for a worker', sub: 'No worker has taken this frame yet.' };
    case 'assigned': return { chip: 'Rendering', title: `${by} is rendering`, sub: 'The frame arrives encrypted; the key comes with the payment.' };
    case 'encrypted': return { chip: 'Paying', title: `Paying ${by}`, sub: 'The key arrives with the payment.' };
    case 'paid': return { chip: 'Paying', title: 'Checking the frame', sub: `${by} is paid; your browser verifies what it sent.` };
    case 'verified': return { chip: 'Verified', title: '', sub: '' };
    case 'failed': {
      const reason = (s.attempt && cellVerdict(s.attempt, browser)) ?? s.attempt?.cb?.reason;
      const title = (reason && FAIL_TITLE[reason]) || 'Failed';
      return { chip: 'Failed', title, sub: `${by}'s frame did not pass the check. It goes to another worker.` };
    }
  }
}
