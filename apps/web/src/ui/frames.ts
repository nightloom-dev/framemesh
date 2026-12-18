import type { Hex, Verdict, WorkerId } from '@framemesh/protocol';
import type { Attempt } from '../state/job.ts';
import { cellState, type CellState } from '../verify/logic.ts';

/** Groups of the "Frames" filter. Paying: the key is still in transit, or the frame is paid and awaits browser verification. */
export type Group = 'verified' | 'rendering' | 'paying' | 'queued' | 'failed';
export const GROUPS: Group[] = ['verified', 'rendering', 'paying', 'queued', 'failed'];
export const GROUP_LABEL: Record<Group, string> = { verified: 'Verified', rendering: 'Rendering', paying: 'Paying', queued: 'Queued', failed: 'Failed' };

export type SlotState = CellState | 'queued';

const GROUP_OF: Record<SlotState, Group> = { assigned: 'rendering', encrypted: 'paying', paid: 'paying', verified: 'verified', failed: 'failed', queued: 'queued' };

/** Grid frame: current attempt and state; a frame not yet assigned has no attempt. */
export interface Slot {
  k: number;
  attempt?: Attempt;
  past: Attempt[];
  state: SlotState;
  group: Group;
  worker?: WorkerId;
  /** frame has been reassigned to another worker */
  retried: boolean;
}

type Check = (h: Hex) => { result?: { verdict: Verdict } } | undefined;

/** All job frames 0..total-1: those seen in events and those not yet assigned (Queued = total − seen). */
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

/** Filters combine; a frame not yet assigned has no worker, so a worker filter hides it. */
export const applyFilter = (all: Slot[], f: Filter): Slot[] => all.filter((s) => (f.group === null || s.group === f.group) && (f.worker === null || s.worker === f.worker));

export const groupCounts = (all: Slot[]): Record<Group, number> => {
  const n: Record<Group, number> = { verified: 0, rendering: 0, paying: 0, queued: 0, failed: 0 };
  for (const s of all) n[s.group]++;
  return n;
};

/** Latest arrived frame: the latest attempt with a ciphertext (payment_hash) by assigned_ts; if none arrived, the last assigned one. */
export function latestK(all: Slot[]): number | null {
  const pick = (ok: (a: Attempt) => boolean) => {
    let best: Slot | null = null;
    for (const s of all) if (s.attempt && ok(s.attempt) && (!best || s.attempt.assigned_ts >= best.attempt!.assigned_ts)) best = s;
    return best ? best.k : null;
  };
  return pick((a) => !!a.payment_hash) ?? pick(() => true);
}
