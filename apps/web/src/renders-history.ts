// Renders of this browser (localStorage): the server has no job list (ADR-0021).
import type { DemoSceneId } from '@framemesh/protocol';

export const RENDERS_KEY = 'framemesh.renders';
export const MAX_RENDERS = 50;

export interface RenderEntry {
  job_id: string;
  /** demo scene id or `upload` */
  scene: DemoSceneId | 'upload';
  /** ISO 8601, UTC */
  created_at: string;
  /** CB trips for the job (Studio Live); missing field = 0 */
  trips?: number;
}

/** Malformed JSON -> empty list; malformed entries are skipped. */
export function loadRenders(storage: Pick<Storage, 'getItem'>): RenderEntry[] {
  try {
    const raw: unknown = JSON.parse(storage.getItem(RENDERS_KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw.filter((e): e is RenderEntry => typeof e?.job_id === 'string' && typeof e.scene === 'string' && typeof e.created_at === 'string')
      : [];
  } catch {
    return [];
  }
}

/** Newest first, no duplicate ids, at most MAX_RENDERS. If storage is unavailable the write is silently skipped: history matters less than the job. */
export function addRender(storage: Pick<Storage, 'getItem' | 'setItem'>, entry: RenderEntry): void {
  const list = [entry, ...loadRenders(storage).filter((e) => e.job_id !== entry.job_id)].slice(0, MAX_RENDERS);
  try {
    storage.setItem(RENDERS_KEY, JSON.stringify(list));
  } catch {
    /* quota or private mode */
  }
}

/** Removes an entry from history (the stand forgot the job). Silent if storage is unavailable, like addRender. */
export function removeRender(storage: Pick<Storage, 'getItem' | 'setItem'>, jobId: string): void {
  try {
    storage.setItem(RENDERS_KEY, JSON.stringify(loadRenders(storage).filter((e) => e.job_id !== jobId)));
  } catch {
    /* quota or private mode */
  }
}

/** Stores the job's CB trip count, only upward (after a tab reload the session count may have restarted). Silent if there is no entry or storage is unavailable. */
export function setTrips(storage: Pick<Storage, 'getItem' | 'setItem'>, jobId: string, trips: number): void {
  const list = loadRenders(storage);
  const e = list.find((x) => x.job_id === jobId);
  if (!e || (e.trips ?? 0) >= trips) return;
  e.trips = trips;
  try {
    storage.setItem(RENDERS_KEY, JSON.stringify(list));
  } catch {
    /* quota or private mode */
  }
}
