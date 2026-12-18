import type { Hex, Verdict } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import type { Attempt } from '../state/job.ts';
import { applyFilter, barHeights, groupCounts, lastTs, latestK, MIN_BAR, QUEUED_BAR, renderMs, slots } from './frames.ts';

const h = (n: number) => `0x${String(n).repeat(64)}` as Hex;
const at = (worker: 'w1' | 'w2', ts: number, extra: Partial<Attempt> = {}): Attempt => ({ worker, assigned_ts: ts, ...extra });
const frames: Record<number, Attempt[]> = {
  0: [at('w1', 1, { payment_hash: h(1), preimage: h(2) })], // paid, browser verified PASS
  1: [at('w2', 2, { payment_hash: h(3) })], // encrypted
  2: [at('w2', 3)], // assigned
  3: [at('w2', 4, { verdict: 'SSIM_FAIL' }), at('w1', 5)], // reassigned
};
const checks: Record<string, Verdict> = { [h(1)]: 'PASS' };
const check = (x: Hex) => (checks[x] ? { result: { verdict: checks[x]! } } : undefined);
const all = slots(frames, 6, check);

describe('frames', () => {
  it('states and counters; Queued = total − seen', () => {
    expect(all.map((s) => s.state)).toEqual(['verified', 'encrypted', 'assigned', 'assigned', 'queued', 'queued']);
    expect(groupCounts(all)).toEqual({ verified: 1, rendering: 2, paying: 1, queued: 2, failed: 0 });
    expect(all[3]!.retried).toBe(true);
  });

  it('filters combine; a worker filter hides Queued', () => {
    expect(applyFilter(all, { group: null, worker: null })).toHaveLength(6);
    expect(applyFilter(all, { group: 'rendering', worker: 'w2' }).map((s) => s.k)).toEqual([2]);
    expect(applyFilter(all, { group: null, worker: 'w2' }).map((s) => s.k)).toEqual([1, 2]);
    expect(applyFilter(all, { group: 'queued', worker: 'w1' })).toEqual([]);
  });

  it('latestK is the latest attempt; empty gives null', () => {
    expect(latestK(all)).toBe(1); // arrived (with ciphertext): 0 and 1; 1 is later. Assigned-only 3 does not count
    expect(latestK(slots({ 0: [at('w1', 1)], 1: [at('w2', 2)] }, 2, check))).toBe(1); // none arrived: the last assigned one
    expect(latestK(slots({}, 2, check))).toBeNull();
  });
});

describe('barcode heights: render time', () => {
  // frames 0..3 rendered 10, 20, 30 and 40 s; 4 recomputed (10 s + 20 s); 5 rendering since t=100 s; 6 queued
  const s = (n: number) => n * 1000;
  const bars: Record<number, Attempt[]> = {
    0: [at('w1', s(0), { encrypted_ts: s(10) })],
    1: [at('w1', s(0), { encrypted_ts: s(20) })],
    2: [at('w2', s(0), { encrypted_ts: s(30) })],
    3: [at('w2', s(0), { encrypted_ts: s(40) })],
    4: [at('w2', s(0), { encrypted_ts: s(10), cb: { reason: 'GCM_AUTH_FAIL', loss: 1 } }), at('w1', s(50), { encrypted_ts: s(70) })],
    5: [at('w1', s(100))],
  };
  const list = slots(bars, 7, () => undefined);

  it('sums attempts; a rendering frame counts up to now; a queued one has no time', () => {
    expect(renderMs(list[4]!, s(200))).toBe(s(30));
    expect(renderMs(list[5]!, s(105))).toBe(s(5));
    expect(renderMs(list[6]!, s(105))).toBeNull();
    expect(lastTs(list)).toBe(s(100));
  });

  it('fastest = MIN_BAR, ceiling = twice the median, queued = low placeholder; the rendering bar grows', () => {
    const h = barHeights(list, s(105));
    expect(h[0]).toBeCloseTo(MIN_BAR);
    expect(h[1]! < h[2]! && h[2]! < h[3]!).toBe(true);
    expect(h[4]).toBeCloseTo(h[2]!); // two tries: as high as the 30 s frame, above its 10 s first attempt
    expect(h[6]).toBe(QUEUED_BAR);
    const later = barHeights(list, s(1000));
    expect(later[5]).toBe(1); // a very long frame stops at the ceiling
    expect(later[0]).toBeCloseTo(MIN_BAR); // and does not flatten the rest
    expect(h[5]).toBeLessThan(later[5]!);
  });
});
