// Чистая логика /guide: разбор metrics.jsonl и отметки шагов. Без DOM и fetch.
import type { FrameMetrics } from '@framemesh/protocol';

export const STEPS_KEY = 'framemesh.guide.steps';
export const STEP_COUNT = 5;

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

/** Запись по умолчанию: /replay/index.json → metrics.jsonl; null — записи нет. */
export async function loadDefaultMetrics(fetchFn: typeof fetch = fetch): Promise<FrameMetrics[] | null> {
  const idx = await fetchFn('/replay/index.json');
  if (!idx.ok || !idx.headers.get('content-type')?.includes('json')) return null;
  const run = ((await idx.json()) as { default?: string }).default;
  if (!run) return null;
  const res = await fetchFn(`/replay/${encodeURIComponent(run)}/metrics.jsonl`);
  if (!res.ok || res.headers.get('content-type')?.includes('text/html')) return null;
  return parseMetricsJsonl(await res.text());
}
