import type { FrameMetrics, MetricsSummary } from './types.ts';

/** nearest-rank: значение с индексом ceil(p·n) − 1 в отсортированном массиве. */
function pct(sorted: number[], p: number): number {
  return sorted.length ? sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]! : 0;
}

function p50p95(rows: FrameMetrics[], f: 'render_ms' | 'encrypt_ms' | 'payment_ms' | 'verify_ms') {
  const s = rows.map((r) => r[f]).sort((a, b) => a - b);
  return { p50: pct(s, 0.5), p95: pct(s, 0.95) };
}

export function summarizeMetrics(rows: FrameMetrics[]): MetricsSummary {
  const frames = rows.length;
  const passed = rows.filter((r) => r.verdict === 'PASS').length;
  return {
    frames,
    passed,
    success_rate: frames ? passed / frames : 0,
    render_ms: p50p95(rows, 'render_ms'),
    encrypt_ms: p50p95(rows, 'encrypt_ms'),
    payment_ms: p50p95(rows, 'payment_ms'),
    verify_ms: p50p95(rows, 'verify_ms'),
    blob_bytes_avg: frames ? rows.reduce((a, r) => a + r.blob_bytes, 0) / frames : 0,
    fee_total: rows.reduce((a, r) => a + r.fee, 0),
  };
}
