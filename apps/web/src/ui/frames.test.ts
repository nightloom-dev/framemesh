import type { Hex, Verdict } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import type { Attempt } from '../state/job.ts';
import { applyFilter, groupCounts, latestK, plate, slots } from './frames.ts';

const h = (n: number) => `0x${String(n).repeat(64)}` as Hex;
const at = (worker: 'w1' | 'w2', ts: number, extra: Partial<Attempt> = {}): Attempt => ({ worker, assigned_ts: ts, ...extra });
const frames: Record<number, Attempt[]> = {
  0: [at('w1', 1, { payment_hash: h(1), preimage: h(2) })], // оплачен, браузер проверил PASS
  1: [at('w2', 2, { payment_hash: h(3) })], // encrypted
  2: [at('w2', 3)], // assigned
  3: [at('w2', 4, { verdict: 'SSIM_FAIL' }), at('w1', 5)], // ушёл другому
};
const checks: Record<string, Verdict> = { [h(1)]: 'PASS' };
const check = (x: Hex) => (checks[x] ? { result: { verdict: checks[x]! } } : undefined);
const all = slots(frames, 6, check);

describe('frames', () => {
  it('состояния и счётчики; Queued = total − увиденные', () => {
    expect(all.map((s) => s.state)).toEqual(['verified', 'encrypted', 'assigned', 'assigned', 'queued', 'queued']);
    expect(groupCounts(all)).toEqual({ verified: 1, rendering: 2, paying: 1, queued: 2, failed: 0 });
    expect(all[3]!.retried).toBe(true);
  });

  it('фильтры сочетаются; под фильтром воркера Queued скрыт', () => {
    expect(applyFilter(all, { group: null, worker: null })).toHaveLength(6);
    expect(applyFilter(all, { group: 'rendering', worker: 'w2' }).map((s) => s.k)).toEqual([2]);
    expect(applyFilter(all, { group: null, worker: 'w2' }).map((s) => s.k)).toEqual([1, 2]);
    expect(applyFilter(all, { group: 'queued', worker: 'w1' })).toEqual([]);
  });

  it('latestK — самая поздняя попытка; пусто — null', () => {
    expect(latestK(all)).toBe(1); // пришедшие (с шифротекстом): 0 и 1; 1 позже. Назначенный 3 не в счёт
    expect(latestK(slots({ 0: [at('w1', 1)], 1: [at('w2', 2)] }, 2, check))).toBe(1); // пришедших нет — последний назначенный
    expect(latestK(slots({}, 2, check))).toBeNull();
  });

  it('плашка провала — слова, без кодов', () => {
    const failed = slots({ 0: [at('w2', 1, { verdict: 'TILE_FAIL', preimage: h(2), payment_hash: h(5) })] }, 1, check)[0]!;
    expect(plate(failed)).toMatchObject({ chip: 'Failed', title: 'Upscaled frame' });
    expect(plate(all[1]!)).toMatchObject({ chip: 'Paying', title: 'Paying W2' });
    expect(plate(all[5]!).chip).toBe('Queued');
  });
});
