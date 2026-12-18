// Чистая сборка строк списка рендеров: история браузера + ответы GET /api/jobs/<id> (ADR-0021). Без DOM.
import { DEMO_SCENES, type JobInfo, type ReplayIndex } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { formatCkb, workerLabel } from '../format.ts';
import type { RenderEntry } from '../renders-history.ts';
import { renderHref, replayHref } from '../routes.ts';
import { replayBase } from '../session-logic.ts';
import { createLimiter } from '../source/types.ts';
import { statusWord } from '../ui/status.ts';

/** Ответ стенда по одному джобу: известен, забыт (404: джобы живут в памяти coordinator) или не получен. */
export type StatusResult = { kind: 'ok'; info: JobInfo } | { kind: 'forgotten' } | { kind: 'unavailable' };

/** Столбик штрихкода на кадр: проверен (PASS), провал (штриховка), ещё нет вердикта (пустая ниша). */
export type Bar = 'verified' | 'failed' | 'empty';

export interface RenderRow {
  /** запись Replay или рендер этого браузера */
  recording: boolean;
  id: string;
  /** читаемое имя: название сцены, у записи — имя записи */
  title: string;
  href: string;
  /** статус как пришёл (`done`, `running`…); null — не известен (грузится, забыт, стенд недоступен) */
  status: string | null;
  /** одно слово строчными (statusWord, SPEC §10; заглавную ставит css): running, paused, complete, stopped…; null — стенд недоступен */
  label: string | null;
  forgotten: boolean;
  /** штрихкод: столбик на кадр по вердиктам; пусто — данных нет */
  bars: Bar[];
  /** «7 / 24»; '' — не известно */
  frames: string;
  /** CKB без единицы (formatCkb); '' — ноль или не известно (ноль не новость) */
  paid: string;
  paidShannons: number;
  /** провалы CB × цена; null — провалов нет */
  lost: string | null;
  lostShannons: number;
  /** «W2 cut off» */
  lostNote: string;
  /** tx квитанции на L1 */
  tx: string | null;
  /** готовый рендер без квитанции — кнопка получить квитанцию */
  canAnchor: boolean;
  /** квитанция есть, но не committed — опрашиваем */
  anchorPending: boolean;
  /** ISO 8601 создания; null — у записи нет */
  startedAt: string | null;
  /** ссылка на ZIP; null — нечего скачать */
  download: string | null;
}

export type RenderFilter = 'all' | 'complete' | 'paused' | 'breaker';

const barsOf = (info: JobInfo): Bar[] => {
  const by = new Map(info.verdicts.map((v) => [v.k, v.verdict]));
  return Array.from({ length: info.frames }, (_, k): Bar => (!by.has(k) ? 'empty' : by.get(k) === 'PASS' ? 'verified' : 'failed'));
};

/** Превью демо-сцены: кадр, отрендеренный Cycles из `scenes/<id>.blend` размером джоба; лежит в `public/scenes/`. */
export const scenePreview = (scene: string): string => `/scenes/${scene}.jpg`;

export const sceneTitle = (scene: string): string => DEMO_SCENES.find((s) => s.scene_id === scene)?.title ?? 'Custom .blend';

/** История + известные статусы (по id) + записи Replay → строки таблицы. Нет записи в `statuses` — статус грузится. */
export function buildRows(history: RenderEntry[], statuses: Record<string, StatusResult>, standDown = false, index: ReplayIndex | null = null): RenderRow[] {
  const renders = history.map((e): RenderRow => {
    const st = statuses[e.job_id];
    const ok = st?.kind === 'ok' ? st.info : null;
    const bad = ok ? ok.verdicts.filter((v) => v.verdict !== 'PASS') : [];
    const workers = [...new Set(bad.map((v) => workerLabel(v.worker)))];
    // verdicts хранит последний вердикт на кадр: после CB кадр пересчитан и стал PASS, срабатывание помнит только история (trips)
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

/** Итог: «0.60 CKB paid» и «0.15 CKB lost»; ноль — null (не новость). Записи не считаются: платежей в них нет в index.json. */
export function summarize(rows: RenderRow[]): { paid: string | null; lost: string | null } {
  const mine = rows.filter((r) => !r.recording);
  const paid = mine.reduce((a, r) => a + r.paidShannons, 0);
  const lost = mine.reduce((a, r) => a + r.lostShannons, 0);
  return { paid: paid ? `${formatCkb(paid)} CKB paid` : null, lost: lost ? `${formatCkb(lost)} CKB lost` : null };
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
