// Чистая логика /guide: разбор metrics.jsonl и отметки шагов. Без DOM; единственный запрос — metrics.jsonl (со сроком).
import type { FrameMetrics, MetricsSummary } from '@framemesh/protocol';
import { formatMs } from '../format.ts';
import { replayBase, resolveRun } from '../session-logic.ts';
import { fetchReplayIndex, indexOf } from '../source/replay.ts';
import { SOURCE_TIMEOUT_MS, withTimeout } from '../source/types.ts';

export const STEPS_KEY = 'framemesh.guide.steps';

/** 2-minute judge test (SPEC §9.2): один список для /guide и Overview; отметки ставит судья руками (R-13). */
export const JUDGE_STEPS: { title: string; text: string; href: string; link: string }[] = [
  { title: 'Render and watch frames unlock', text: 'Pick a scene and press Render over Fiber. Each frame arrives as AES-256-GCM ciphertext and opens when its payment settles and returns the key.', href: '/studio', link: 'Go to Studio' },
  { title: 'Inspect one frame', text: 'Click any frame in the grid. The Inspector shows its checks and the hash of the payment: SHA-256(preimage) = payment_hash.', href: '/studio', link: 'Go to the grid' },
  { title: 'Break it on purpose', text: 'In the Workers tab, open Chaos test and choose what W2 does next: a garbage frame, a low-sample upscale or a wrong AES key. The circuit breaker trips and W2 is cut off.', href: '/studio', link: 'Go to Chaos test' },
  { title: 'Pause and compare', text: 'Pause on any frame. What you have not spent stays in the Artist channel; nothing is held as prepaid credit.', href: '/studio', link: 'Go to Pause' },
  { title: 'Finish and anchor on CKB L1', text: 'When all frames verify, anchor the render receipt. A fresh transaction appears in Pudge Explorer and the render shows its receipt in Renders.', href: '/studio', link: 'Go to Anchor' },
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

/** Шаги установки add-on (адрес стенда — отдельной строкой в AddonInstall). */
export const ADDON_STEPS = [
  'Download the add-on.',
  'In Blender, open Edit → Preferences → Add-ons, choose Install from Disk, pick framemesh_addon.py and enable it.',
  'Open Render Properties → FrameMesh and paste this stand\'s address into Coordinator URL. A copy of the site with the recording only (static, no backend) is not a coordinator.',
] as const;

export const ADDON_LIMITS = 'The stand accepts up to 48 frames and up to 256 Cycles samples. Rendering is on CPU: a small size such as 384×216 takes seconds.';
