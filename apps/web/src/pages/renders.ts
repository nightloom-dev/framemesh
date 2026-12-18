// Pure build of render list rows: browser history + GET /api/jobs/<id> answers (ADR-0021). No DOM.
import { DEMO_SCENES, type JobInfo, type ReplayIndex } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { formatCkb, workerLabel } from '../format.ts';
import type { RenderEntry } from '../renders-history.ts';
import { renderHref, replayHref } from '../routes.ts';
import { replayBase } from '../session-logic.ts';
import { createLimiter } from '../source/types.ts';
import { statusWord } from '../ui/status.ts';

/** Stand answer for one job: known, forgotten (404: jobs live in coordinator memory) or not received. */
export type StatusResult = { kind: 'ok'; info: JobInfo } | { kind: 'forgotten' } | { kind: 'unavailable' };

/** Barcode bar per frame: verified (PASS), failed (hatched), no verdict yet (empty niche). */
export type Bar = 'verified' | 'failed' | 'empty';

export interface RenderRow {
  /** a Replay recording or a render from this browser */
  recording: boolean;
  id: string;
  /** readable name: the scene title, or the recording name for a recording */
  title: string;
  href: string;
  /** status as received (`done`, `running`…); null: unknown (loading, forgotten, stand unavailable) */
  status: string | null;
  /** one lowercase word (statusWord, SPEC §10; css capitalizes): running, paused, complete, stopped…; null: stand unavailable */
  label: string | null;
  forgotten: boolean;
  /** barcode: one bar per frame from verdicts; empty: no data */
  bars: Bar[];
  /** "7 / 24"; '': unknown */
  frames: string;
  /** CKB without unit (formatCkb); '': zero or unknown (zero is not news) */
  paid: string;
  paidShannons: number;
  /** CB failures × price; null: no failures */
  lost: string | null;
  lostShannons: number;
  /** "W2 cut off" */
  lostNote: string;
  /** L1 receipt tx */
  tx: string | null;
  /** finished render without a receipt: show the get-receipt button */
  canAnchor: boolean;
  /** receipt exists but not committed: keep polling */
  anchorPending: boolean;
  /** creation time, ISO 8601; null for a recording */
  startedAt: string | null;
  /** ZIP link; null: nothing to download */
  download: string | null;
}

export type RenderFilter = 'all' | 'complete' | 'paused' | 'breaker';

const barsOf = (info: JobInfo): Bar[] => {
  const by = new Map(info.verdicts.map((v) => [v.k, v.verdict]));
  return Array.from({ length: info.frames }, (_, k): Bar => (!by.has(k) ? 'empty' : by.get(k) === 'PASS' ? 'verified' : 'failed'));
};

/** Demo scene preview: a frame rendered by Cycles from `scenes/<id>.blend` at job size; lives in `public/scenes/`. */
export const scenePreview = (scene: string): string => `/scenes/${scene}.jpg`;

export const sceneTitle = (scene: string): string => DEMO_SCENES.find((s) => s.scene_id === scene)?.title ?? 'Custom .blend';

/** History + known statuses (by id) + Replay recordings → table rows. No entry in `statuses` means the status is loading. */
export function buildRows(history: RenderEntry[], statuses: Record<string, StatusResult>, standDown = false, index: ReplayIndex | null = null): RenderRow[] {
  const renders = history.map((e): RenderRow => {
    const st = statuses[e.job_id];
    const ok = st?.kind === 'ok' ? st.info : null;
    const bad = ok ? ok.verdicts.filter((v) => v.verdict !== 'PASS') : [];
    const workers = [...new Set(bad.map((v) => workerLabel(v.worker)))];
    // verdicts keeps the last verdict per frame: after CB the frame is re-rendered and becomes PASS; only history (trips) remembers the trip
    const lostCount = ok ? Math.max(e.trips ?? 0, bad.length) : 0;
    const paidShannons = ok ? (ok.verdicts.length + lostCount - bad.length) * ok.price : 0;
    const lostShannons = ok ? lostCount * ok.price : 0;
    return {
      recording: false,
      id: e.job_id,
      title: sceneTitle(e.scene),
      href: renderHref(e.job_id),
      status: ok?.status ?? null,
      label: standDown ? null : ok ? statusWord(ok.status) : !st ? 'loading' : st.kind === 'forgotten' ? 'forgotten' : 'unknown',
      forgotten: st?.kind === 'forgotten',
      bars: ok ? barsOf(ok) : [],
      frames: ok ? `${ok.verified} / ${ok.frames}` : '',
      paid: paidShannons ? formatCkb(paidShannons) : '',
      paidShannons,
      lost: lostCount ? formatCkb(lostShannons) : null,
      lostShannons,
      lostNote: workers.length ? `${workers.join(', ')} cut off` : '',
      tx: ok?.anchor?.tx_hash ?? null,
      anchorPending: ok?.anchor?.status === 'pending',
      canAnchor: ok?.status === 'done' && !ok.anchor,
      startedAt: e.created_at,
      download: ok?.status === 'done' ? `/api/jobs/${encodeURIComponent(e.job_id)}/output.zip` : null,
    };
  });
  const recordings = replayRuns(index).map((r): RenderRow => ({
    recording: true, id: r.run, title: r.run, href: replayHref(r.run), status: null, label: 'recording', forgotten: false, bars: [],
    frames: '', paid: '', paidShannons: 0, lost: null, lostShannons: 0, lostNote: '', tx: null, anchorPending: false, canAnchor: false, startedAt: null,
    download: index?.outputs?.[r.run]?.includes('zip') ? `${replayBase(r.run)}/output.zip` : null,
  }));
  return [...renders, ...recordings];
}

export const matchesFilter = (r: RenderRow, f: RenderFilter): boolean =>
  f === 'all' || (f === 'complete' ? r.status === 'done' : f === 'paused' ? r.status === 'paused' : r.lostShannons > 0);

export const filterCounts = (rows: RenderRow[]): Record<RenderFilter, number> => ({
  all: rows.length,
  complete: rows.filter((r) => matchesFilter(r, 'complete')).length,
  paused: rows.filter((r) => matchesFilter(r, 'paused')).length,
  breaker: rows.filter((r) => matchesFilter(r, 'breaker')).length,
});

/** Totals: "0.60 CKB paid" and "0.15 CKB lost"; zero is null (not news). Recordings are not counted: index.json has no payments for them. */
export function summarize(rows: RenderRow[]): { paid: string | null; lost: string | null } {
  const mine = rows.filter((r) => !r.recording);
  const paid = mine.reduce((a, r) => a + r.paidShannons, 0);
  const lost = mine.reduce((a, r) => a + r.lostShannons, 0);
  return { paid: paid ? `${formatCkb(paid)} CKB paid` : null, lost: lost ? `${formatCkb(lost)} CKB lost` : null };
}

/** Job statuses, at most 4 requests at once; `onStatus` is called as answers arrive, never after `signal.abort()`. */
export async function loadStatuses(
  ids: string[],
  get: (id: string, signal: AbortSignal) => Promise<JobInfo>,
  onStatus: (id: string, s: StatusResult) => void,
  signal: AbortSignal,
): Promise<void> {
  const limit = createLimiter();
  await Promise.all(
    ids.map((id) =>
      limit(async () => {
        if (signal.aborted) return; // the queue sends no requests after abort
        try {
          const info = await get(id, signal);
          if (!signal.aborted) onStatus(id, { kind: 'ok', info });
        } catch (e) {
          if (signal.aborted) return;
          onStatus(id, { kind: isNotFound(e) ? 'forgotten' : 'unavailable' });
        }
      }),
    ),
  );
}

/** Status loading for an effect: no network, stand unavailable or empty ids means no requests (undefined); otherwise returns a cleanup that aborts the requests and the queue. */
export function watchStatuses(
  { network, down, ids }: { network: unknown; down: boolean; ids: string[] },
  get: (id: string, signal: AbortSignal) => Promise<JobInfo>,
  onStatus: (id: string, s: StatusResult) => void,
): (() => void) | undefined {
  if (!network || down || !ids.length) return;
  const ac = new AbortController();
  void loadStatuses(ids, get, onStatus, ac.signal);
  return () => ac.abort();
}

/** Recordings from the index: the default recording first, then outputs keys without duplicates. */
export function replayRuns(index: ReplayIndex | null): { run: string; isDefault: boolean }[] {
  if (!index) return [];
  const runs = [index.default, ...Object.keys(index.outputs ?? {})].filter(Boolean);
  return [...new Set(runs)].map((run) => ({ run, isDefault: run === index.default }));
}
