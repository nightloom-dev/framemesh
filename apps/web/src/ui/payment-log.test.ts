import { describe, expect, it } from 'vitest';
import type { Attempt } from '../state/job.ts';
import type { PaymentRow } from '../verify/logic.ts';
import { logLine } from './payment-log.ts';

const hash = `0x${'a'.repeat(64)}` as const;
const row = (p: Partial<PaymentRow> = {}): PaymentRow => ({ key: `0:${hash}`, k: 0, worker: 'w1', ckb: '0.0075', fee: 7_500_000, payment_ms: 12, hashOk: true, verdict: 'PASS', ssim: 0.9, tile: 0.99, ...p });
const frames: Record<number, Attempt[]> = { 0: [{ worker: 'w1', assigned_ts: 5000, payment_hash: hash }] };

describe('logLine', () => {
  it('PASS — VERIFIED с суммой в CKB, мс, SHA-256 OK, SSIM и тайлом', () => {
    expect(logLine(row(), frames, 15_000_000)).toEqual({ time: '0:00', tag: 'VERIFIED', main: 'F0 · W1 verified', sub: '0.225 CKB · 12 ms · SHA-256 OK · SSIM 0.900 · tile 0.990' });
  });
  it('нет вердикта — PAID; провал — CB с кодом', () => {
    expect(logLine(row({ verdict: undefined, hashOk: null, ssim: undefined, tile: undefined }), frames, null)).toMatchObject({ tag: 'PAID', sub: '— CKB · 12 ms' });
    expect(logLine(row({ verdict: 'SSIM_FAIL' }), frames, 1)).toMatchObject({ tag: 'CB', main: 'F0 · W1 SSIM_FAIL' });
  });
});
