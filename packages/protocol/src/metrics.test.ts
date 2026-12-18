import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { summarizeMetrics } from './metrics.ts';
import type { FrameMetrics } from './types.ts';

const row = (n: number, verdict: FrameMetrics['verdict'] = 'PASS'): FrameMetrics => ({
  k: n, worker: 'w1' as FrameMetrics['worker'], render_ms: n, encrypt_ms: n, payment_ms: n,
  verify_ms: n, blob_bytes: 100, fee: 750000, verdict,
});
const seq = (n: number) => Array.from({ length: n }, (_, i) => row(n - i)); // 1..n in reverse order

describe('summarizeMetrics', () => {
  it('nearest-rank percentiles', () => {
    expect(summarizeMetrics(seq(1)).render_ms).toEqual({ p50: 1, p95: 1 });
    expect(summarizeMetrics(seq(2)).verify_ms).toEqual({ p50: 1, p95: 2 });
    expect(summarizeMetrics(seq(20)).encrypt_ms).toEqual({ p50: 10, p95: 19 });
    expect(summarizeMetrics(seq(100)).payment_ms).toEqual({ p50: 50, p95: 95 });
  });
  it('success_rate, mean and fee_total', () => {
    const s = summarizeMetrics([row(1), row(2, 'SSIM_FAIL'), row(3), row(4, 'HASH_MISMATCH')]);
    expect(s).toMatchObject({ frames: 4, passed: 2, success_rate: 0.5, blob_bytes_avg: 100, fee_total: 3000000 });
    expect(Number.isInteger(s.fee_total)).toBe(true);
  });
  it('empty input → zeros', () => {
    const z = { p50: 0, p95: 0 };
    expect(summarizeMetrics([])).toEqual({
      frames: 0, passed: 0, success_rate: 0, render_ms: z, encrypt_ms: z, payment_ms: z, verify_ms: z,
      blob_bytes_avg: 0, fee_total: 0,
    });
  });
  it('synthetic recording: frames = number of rows', () => {
    const url = new URL('../../../apps/web/public/replay/synthetic/metrics.jsonl', import.meta.url);
    const rows = readFileSync(url, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as FrameMetrics);
    expect(summarizeMetrics(rows).frames).toBe(rows.length);
  });
});
