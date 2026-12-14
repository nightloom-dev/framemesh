import type { AnchorInfo, JobInfo } from '@framemesh/protocol';
import { getJson } from '../api.ts';

export type OutputPlan = 'none' | 'player' | 'unavailable';

/** Есть ли источник MP4: Replay — файл в индексе записи (outputs); Live — хотя бы один PASS-кадр. */
export const mp4Source = (replay: boolean, outputs: readonly string[], passCount: number): boolean =>
  replay ? outputs.includes('mp4') : passCount > 0;

/** Что показывать из MP4: нет источника (PASS-кадров / файла записи) — ничего; ошибка загрузки видео — «недоступно»; иначе плеер. */
export function mp4Plan(hasSource: boolean, videoFailed: boolean): OutputPlan {
  return !hasSource ? 'none' : videoFailed ? 'unavailable' : 'player';
}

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
