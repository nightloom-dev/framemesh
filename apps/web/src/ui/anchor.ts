import type { AnchorInfo, JobInfo } from '@framemesh/protocol';
import { getJson } from '../api.ts';
import { INFO_TIMEOUT_MS, withTimeout } from '../source/types.ts';

export type OutputPlan = 'none' | 'player' | 'unavailable';

/** Есть ли источник MP4: Replay — файл в индексе записи (outputs); Live — хотя бы один PASS-кадр. */
export const mp4Source = (replay: boolean, outputs: readonly string[], passCount: number): boolean =>
  replay ? outputs.includes('mp4') : passCount > 0;

/** Что показывать из MP4: нет источника (PASS-кадров / файла записи) — ничего; ошибка загрузки видео — «недоступно»; иначе плеер. */
export function mp4Plan(hasSource: boolean, videoFailed: boolean): OutputPlan {
  return !hasSource ? 'none' : videoFailed ? 'unavailable' : 'player';
}

/** Опрашивает GET /api/jobs/:id каждые intervalMs до anchor.status === 'committed'. Запрос ограничен INFO_TIMEOUT_MS; пока прежний не завершён, новый не начинается. Возвращает stop. */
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
