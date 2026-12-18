// Pure logic for /guide: metrics.jsonl parsing and step checkmarks. No DOM; the only request is metrics.jsonl (with a timeout).
import type { FrameMetrics, MetricsSummary } from '@framemesh/protocol';
import { formatMs } from '../format.ts';
import { replayBase, resolveRun } from '../session-logic.ts';
import { fetchReplayIndex, indexOf } from '../source/replay.ts';
import { SOURCE_TIMEOUT_MS, withTimeout } from '../source/types.ts';

export const STEPS_KEY = 'framemesh.guide.steps';

/** 2-minute judge test (SPEC §9.2): the judge ticks steps by hand (R-13). */
export const JUDGE_STEPS: { title: string; text: string; href: string; link: string }[] = [
  { title: 'Render and watch frames unlock', text: 'Pick a scene and press Render over Fiber. Each frame arrives encrypted and opens when its payment settles and returns the key.', href: '/studio', link: 'Go to Studio' },
  { title: 'Inspect one frame', text: 'Click any frame in the grid. The Inspector shows its checks and the receipt of its payment.', href: '/studio', link: 'Go to the grid' },
  { title: 'Break it on purpose', text: 'In the Workers tab, open Chaos test and choose what W2 does next: a garbage frame, a low-sample upscale or a wrong key. The circuit breaker trips and W2 is cut off.', href: '/studio', link: 'Go to Chaos test' },
  { title: 'Pause and compare', text: 'Pause on any frame. What you have not spent stays in your channel; nothing is held as prepaid credit.', href: '/studio', link: 'Go to Pause' },
  { title: 'Finish and write the receipt to CKB L1', text: 'When every frame passes its check, write the render receipt to CKB L1. A fresh transaction appears in Pudge Explorer and Renders shows the receipt.', href: '/studio', link: 'Go to the receipt' },
];
export const STEP_COUNT = JUDGE_STEPS.length;

/**
 * jsonl lines → FrameMetrics; blank lines are skipped. null means there is no recording: empty text or html
 * (vite preview serves index.html with 200 for a missing file). A malformed line throws.
 */
export function parseMetricsJsonl(text: string): FrameMetrics[] | null {
  if (text.trimStart().startsWith('<')) return null;
  const rows = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as FrameMetrics);
  return rows.length ? rows : null;
}

/** Step checkmarks from localStorage: garbage → all unchecked. */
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

/** p50/p95 cells for a stage: p95 = 0 means no measurement (the coordinator writes 0 = unknown), shown as "—". */
export function stageCells(stage: MetricsSummary['render_ms']): [string, string] {
  return stage.p95 === 0 ? ['—', '—'] : [formatMs(stage.p50), formatMs(stage.p95)];
}

/** Default recording: /replay/index.json → metrics.jsonl; null means there is no recording. */
export async function loadDefaultMetrics(fetchFn: typeof fetch = fetch): Promise<{ run: string; rows: FrameMetrics[] } | null> {
  const loaded = await fetchReplayIndex(fetchFn);
  if (loaded && 'error' in loaded) throw new Error(loaded.error);
  const run = resolveRun(null, indexOf(loaded));
  if (!run) return null;
  // the timeout covers the request and reading the body; on timeout it throws and /guide shows "Metrics unavailable: …" as on an index failure
  const rows = await withTimeout(SOURCE_TIMEOUT_MS, async (signal) => {
    const res = await fetchFn(`${replayBase(run)}/metrics.jsonl`, { signal });
    if (!res.ok || res.headers.get('content-type')?.includes('text/html')) return null;
    return parseMetricsJsonl(await res.text());
  });
  return rows && { run, rows };
}

/** Add-on install steps (the stand address is a separate line in AddonInstall). */
export const ADDON_STEPS = [
  'Download the add-on.',
  'In Blender, open Edit → Preferences → Add-ons, choose Install from Disk, pick framemesh_addon.py and enable it.',
  'Open Render Properties → FrameMesh and paste this stand\'s address into Coordinator URL. A copy of the site with the recording only (static, no backend) is not a coordinator.',
] as const;

export const ADDON_LIMITS = 'The stand accepts up to 48 frames and up to 256 Cycles samples. Rendering is on CPU: a small size such as 384×216 takes seconds.';
