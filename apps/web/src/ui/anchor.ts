import type { AnchorInfo, JobInfo } from '@framemesh/protocol';
import { fileExists, getJson } from '../api.ts';

export type OutputPlan = 'none' | 'player' | 'unavailable';

/** Что показывать из MP4: нет PASS-кадров — ничего; ошибка загрузки видео — «недоступно»; иначе плеер. */
export function mp4Plan(passCount: number, videoFailed: boolean): OutputPlan {
  return passCount === 0 ? 'none' : videoFailed ? 'unavailable' : 'player';
}

/** Anchor джоба с сервера (восстановление после перезагрузки вкладки); нет anchor или JobInfo — null. */
export const fetchAnchor = (jobId: string): Promise<AnchorInfo | null> =>
  getJson<JobInfo | null>(`/api/jobs/${encodeURIComponent(jobId)}`).then((i) => i?.anchor ?? null, () => null);

/** Опрашивает GET /api/jobs/:id каждые intervalMs до anchor.status === 'committed'. Возвращает stop. */
export function pollAnchor(
  jobId: string,
  onUpdate: (a: AnchorInfo) => void,
  onError: (e: Error) => void,
  { intervalMs = 3000 }: { intervalMs?: number } = {},
): () => void {
  let stopped = false;
  const tick = async () => {
    try {
      const { anchor } = await getJson<JobInfo>(`/api/jobs/${encodeURIComponent(jobId)}`);
      if (stopped) return;
      if (anchor) onUpdate(anchor);
      if (anchor?.status === 'committed') stop();
    } catch (e) {
      if (!stopped) onError(e instanceof Error ? e : new Error(String(e)));
    }
  };
  const timer = setInterval(tick, intervalMs);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };
  return stop;
}

/** Файлы записи Replay, которые реально лежат рядом (HEAD). */
export async function replayOutputs(base: string): Promise<{ mp4: boolean; zip: boolean }> {
  const [mp4, zip] = await Promise.all([fileExists(`${base}/output.mp4`), fileExists(`${base}/output.zip`)]);
  return { mp4, zip };
}
