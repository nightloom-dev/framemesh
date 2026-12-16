// Чистая логика /guide: разбор metrics.jsonl и отметки шагов. Без DOM; единственный запрос — metrics.jsonl (со сроком).
import type { FrameMetrics, MetricsSummary } from '@framemesh/protocol';
import { formatMs } from '../format.ts';
import { replayBase, resolveRun } from '../session-logic.ts';
import { fetchReplayIndex, indexOf } from '../source/replay.ts';
import { SOURCE_TIMEOUT_MS, withTimeout } from '../source/types.ts';

export const STEPS_KEY = 'framemesh.guide.steps';

/** Judges' 2-Minute Test (SPEC §9.2): один список для /guide и Overview. Шаги 2–5 идут на страницу последнего рендера. */
export const JUDGE_STEPS: { text: string; href: string; link: string }[] = [
  { text: 'Start a render and watch the frames decrypt by preimage.', href: '/app/new', link: 'Open New render' },
  { text: 'Press "Inject Rogue Worker" and see the Circuit Breaker trip.', href: '/app/renders', link: 'Open renders' },
  { text: 'Pause: the unspent remainder stays in the channel.', href: '/app/renders', link: 'Open renders' },
  { text: 'Inspector: SHA-256(preimage) = payment_hash, and the channel balances.', href: '/app/renders', link: 'Open renders' },
  { text: 'Anchor: a fresh transaction appears in Pudge Explorer.', href: '/app/renders', link: 'Open renders' },
];
export const STEP_COUNT = JUDGE_STEPS.length;

/**
 * Строки jsonl → FrameMetrics; пустые строки пропускаются. null — записи нет: пустой текст или html
 * (vite preview на отсутствующий файл отдаёт index.html с кодом 200). Битая строка — исключение.
 */
export function parseMetricsJsonl(text: string): FrameMetrics[] | null {
  if (text.trimStart().startsWith('<')) return null;
  const rows = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as FrameMetrics);
  return rows.length ? rows : null;
}

/** Отметки шагов из localStorage: мусор → все сняты. */
export function parseSteps(raw: string | null): boolean[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return Array.from({ length: STEP_COUNT }, (_, i) => Array.isArray(v) && v[i] === true);
  } catch {
    return Array(STEP_COUNT).fill(false);
  }
}

export function toggleStep(steps: boolean[], i: number): boolean[] {
  return steps.map((s, j) => (j === i ? !s : s));
}

/** Ячейки p50/p95 этапа: p95 = 0 — замера не было (coordinator пишет 0 = unknown), показываем «—». */
export function stageCells(stage: MetricsSummary['render_ms']): [string, string] {
  return stage.p95 === 0 ? ['—', '—'] : [formatMs(stage.p50), formatMs(stage.p95)];
}

/** Запись по умолчанию: /replay/index.json → metrics.jsonl; null — записи нет. */
export async function loadDefaultMetrics(fetchFn: typeof fetch = fetch): Promise<{ run: string; rows: FrameMetrics[] } | null> {
  const loaded = await fetchReplayIndex(fetchFn);
  if (loaded && 'error' in loaded) throw new Error(loaded.error);
  const run = resolveRun(null, indexOf(loaded));
  if (!run) return null;
  // срок на запрос и чтение тела; по сроку — ошибка, /guide показывает «Metrics unavailable: …» как при сбое индекса
  const rows = await withTimeout(SOURCE_TIMEOUT_MS, async (signal) => {
    const res = await fetchFn(`${replayBase(run)}/metrics.jsonl`, { signal });
    if (!res.ok || res.headers.get('content-type')?.includes('text/html')) return null;
    return parseMetricsJsonl(await res.text());
  });
  return rows && { run, rows };
}

/** Add-on steps for the judge; `origin` is what to paste into Coordinator URL (the page's own address, right only when this page is served by a live stand). */
export function addonSteps(origin: string): string[] {
  return [
    'Download the add-on (link above).',
    'In Blender: Edit → Preferences → Add-ons → Install from Disk, pick framemesh_addon.py, enable it.',
    'Open Render Properties → FrameMesh.',
    `Paste ${origin} into Coordinator URL if this page is served by a live FrameMesh stand. A Replay-only copy (no backend) has no coordinator: paste the address of a live stand instead.`,
    'Press Render on FrameMesh.',
  ];
}

export const ADDON_LIMITS = 'The stand accepts up to 48 frames and up to 256 Cycles samples. Rendering is on CPU: a small size such as 384×216 takes seconds.';

/** Индекс записей для списков (Renders): `fetch` по умолчанию живёт здесь (INV-14: разрешённый файл). */
export const loadReplayIndex = (fetchFn: typeof fetch = fetch) => fetchReplayIndex(fetchFn);
