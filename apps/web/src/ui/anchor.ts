import type { AnchorInfo, AnchorResponse, JobInfo } from '@framemesh/protocol';
import { ANCHOR_TIMEOUT_MS, getJson, postJson } from '../api.ts';
import { INFO_TIMEOUT_MS, withTimeout } from '../source/types.ts';

/** POST /api/jobs/:id/anchor with an ANCHOR_TIMEOUT_MS deadline (the response waits for L1 blocks). */
export const postAnchor = (jobId: string) => postJson<AnchorResponse>(`/api/jobs/${encodeURIComponent(jobId)}/anchor`, undefined, ANCHOR_TIMEOUT_MS);

export type OutputPlan = 'none' | 'player' | 'unavailable';

/** Whether an MP4 source exists: Replay needs the file in the recording index (outputs); Live needs at least one PASS frame. */
export const mp4Source = (replay: boolean, outputs: readonly string[], passCount: number): boolean =>
  replay ? outputs.includes('mp4') : passCount > 0;

/** What to show for the MP4: nothing without a source (PASS frames / recording file); "unavailable" if the video failed to load; otherwise the player. */
export function mp4Plan(hasSource: boolean, videoFailed: boolean): OutputPlan {
  return !hasSource ? 'none' : videoFailed ? 'unavailable' : 'player';
}

/** Polls GET /api/jobs/:id every intervalMs until anchor.status === 'committed'. Each request is capped at INFO_TIMEOUT_MS; a new one does not start until the previous one finishes. Returns stop. */
export function pollAnchor(
  jobId: string,
  onUpdate: (a: AnchorInfo) => void,
  onError: (e: Error) => void,
  { intervalMs = 3000 }: { intervalMs?: number } = {},
): () => void {
  let stopped = false;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const { anchor } = await withTimeout(INFO_TIMEOUT_MS, (signal) => getJson<JobInfo>(`/api/jobs/${encodeURIComponent(jobId)}`, signal));
      if (stopped) return;
      if (anchor) onUpdate(anchor);
      if (anchor?.status === 'committed') stop();
    } catch (e) {
      if (!stopped) onError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };
  return stop;
}
