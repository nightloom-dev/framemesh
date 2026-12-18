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

/** Latest event time seen in the job (ms since epoch): the job's clock between events. */
export function lastTs(all: Slot[]): number {
  let t = 0;
  for (const s of all) for (const a of [...s.past, ...(s.attempt ? [s.attempt] : [])]) t = Math.max(t, a.assigned_ts, a.encrypted_ts ?? 0, a.paid_ts ?? 0, a.verified_ts ?? 0, a.cb_ts ?? 0);
  return t;
}

/**
 * Render time of a frame, ms: the sum over its attempts of assignment → ciphertext, so a recomputed frame counts both
 * tries. A frame still rendering counts up to `now`. null: not assigned yet.
 */
export function renderMs(s: Slot, now: number): number | null {
  if (!s.attempt) return null;
  let ms = 0;
  for (const a of [...s.past, s.attempt]) {
    const end = a.encrypted_ts ?? a.cb_ts ?? (a === s.attempt && s.state === 'assigned' ? now : undefined);
    if (end !== undefined) ms += Math.max(0, end - a.assigned_ts);
  }
  return ms;
}

const median = (xs: number[]): number => {
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
};

/** Height of a queued frame's empty placeholder, as a share of the barcode height. */
export const QUEUED_BAR = 0.12;
/** The fastest rendered frame is never shorter than this share, or short bars get lost. */
export const MIN_BAR = 1 / 3;

/**
 * Barcode bar heights (0..1, by frame order): render time on a scale from the fastest finished frame (MIN_BAR) to a
 * ceiling of twice the median (1), so one very slow frame hits the ceiling instead of flattening the rest.
 */
export function barHeights(all: Slot[], now: number): number[] {
  const ms = all.map((s) => renderMs(s, now));
  const done = all.flatMap((s, i) => (s.attempt?.encrypted_ts !== undefined && ms[i] !== null ? [ms[i]!] : []));
  const known = ms.filter((x): x is number => x !== null);
  const base = done.length ? done : known;
  if (!base.length) return ms.map((x) => (x === null ? QUEUED_BAR : MIN_BAR));
  const lo = done.length ? Math.min(...done) : 0;
  const hi = Math.max(2 * median(base), lo + 1);
  return ms.map((x) => (x === null ? QUEUED_BAR : MIN_BAR + (1 - MIN_BAR) * Math.min(1, Math.max(0, (x - lo) / (hi - lo)))));
}
