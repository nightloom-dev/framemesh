// Чистая сборка строк списка рендеров: история браузера + ответы GET /api/jobs/<id> (ADR-0021). Без DOM.
import { DEMO_SCENES, type JobInfo, type ReplayIndex } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { formatCkb, formatUtcMinute } from '../format.ts';
import type { RenderEntry } from '../renders-history.ts';
import { createLimiter } from '../source/types.ts';

/** Ответ стенда по одному джобу: известен, забыт (404: джобы живут в памяти coordinator) или не получен. */
export type StatusResult = { kind: 'ok'; info: JobInfo } | { kind: 'forgotten' } | { kind: 'unavailable' };

export interface RenderRow {
  id: string;
  title: string;
  /** статус для показа; null — статус ещё грузится или стенд недоступен (не запрашивали) */
  status: string | null;
  forgotten: boolean;
  verified: string;
  price: string;
  started: string;
}

/** Превью демо-сцены: кадр, отрендеренный Cycles из `scenes/<id>.blend` размером джоба; лежит в `public/scenes/`. */
export const scenePreview = (scene: string): string => `/scenes/${scene}.jpg`;

export const sceneTitle = (scene: string): string => DEMO_SCENES.find((s) => s.scene_id === scene)?.title ?? 'Custom .blend';

/** История + известные статусы (по id) → строки таблицы. Нет записи в `statuses` — статус грузится. */
export function buildRows(history: RenderEntry[], statuses: Record<string, StatusResult>, standDown = false): RenderRow[] {
  return history.map((e) => {
    const st = statuses[e.job_id];
    const ok = st?.kind === 'ok' ? st.info : null;
    let status: string | null = null;
    if (!standDown) status = !st ? 'Loading…' : ok ? ok.status : st.kind === 'forgotten' ? 'Forgotten by the stand' : 'Status unavailable';
    return {
      id: e.job_id,
      title: sceneTitle(e.scene),
      status,
      forgotten: st?.kind === 'forgotten',
      verified: ok ? `${ok.verified} / ${ok.frames}` : '—',
      price: ok ? formatCkb(ok.price) : '—',
      started: formatUtcMinute(e.created_at),
    };
  });
}

/** Статусы джобов, не больше 4 запросов разом; `onStatus` зовётся по мере ответов, после `signal.abort()` — нет. */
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
        if (signal.aborted) return; // очередь после abort запросов не делает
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

/** Загрузка статусов для эффекта: сети нет, стенд недоступен или ids пусты — запросов нет (undefined); иначе возвращает очистку, прерывающую запросы и очередь. */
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

/** Записи из индекса: запись по умолчанию первой, дальше ключи outputs без повторов. */
export function replayRuns(index: ReplayIndex | null): { run: string; isDefault: boolean }[] {
  if (!index) return [];
  const runs = [index.default, ...Object.keys(index.outputs ?? {})].filter(Boolean);
  return [...new Set(runs)].map((run) => ({ run, isDefault: run === index.default }));
}
