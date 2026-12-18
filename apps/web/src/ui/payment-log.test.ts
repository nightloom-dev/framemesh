import { describe, expect, it } from 'vitest';
import type { Attempt } from '../state/job.ts';
import type { PaymentRow } from '../verify/logic.ts';
import { formatCkb } from '../format.ts';
import { logLine } from './payment-log.ts';

const hash = `0x${'a'.repeat(64)}` as const;
const row = (p: Partial<PaymentRow> = {}): PaymentRow => ({ key: `0:${hash}`, k: 0, worker: 'w1', ckb: '0.0075', fee: 7_500_000, payment_ms: 12, hashOk: true, verdict: 'PASS', ssim: 0.9, tile: 0.99, ...p });
const frames: Record<number, Attempt[]> = { 0: [{ worker: 'w1', assigned_ts: 5000, payment_hash: hash, paid_ts: 20_400, verified_ts: 21_000 }] };

describe('logLine', () => {
  it('time from the event: PASS by verified_ts, PAID by paid_ts, relative to t0 = started_ts', () => {
    expect(logLine(row(), frames, 15_000_000, 5000)).toEqual({ time: '0:16', tag: 'VERIFIED', main: 'F0 · W1 verified', sub: `${formatCkb(22_500_000)} CKB · 12 ms` });
    expect(logLine(row({ verdict: undefined, hashOk: null, ssim: undefined, tile: undefined }), frames, null, 5000)).toMatchObject({ time: '0:15', tag: 'PAID', main: 'F0 · W1 paid', sub: '12 ms' });
  });
  it('without started_ts, t0 is the first assignment; no event gives "—"', () => {
    expect(logLine(row(), frames, 1).time).toBe('0:16');
    expect(logLine(row(), { 0: [{ worker: 'w1', assigned_ts: 0, payment_hash: hash }] }, 1).time).toBe('—');
  });
  it('CB from a.cb (time cb_ts), other rejection is FAIL', () => {
    const cbFrames = { 0: [{ ...frames[0]![0]!, cb: { reason: 'SSIM_FAIL' as const, loss: 1 }, cb_ts: 30_000 }] };
    expect(logLine(row({ verdict: 'SSIM_FAIL' }), cbFrames, 1, 5000)).toMatchObject({ tag: 'CB', time: '0:25', main: 'F0 · W1 cut off: garbage frame' });
    expect(logLine(row({ verdict: 'HASH_MISMATCH' }), frames, 1, 5000)).toMatchObject({ tag: 'FAIL', time: '0:16', main: 'F0 · W1 failed: key does not match the payment' });
  });
});
