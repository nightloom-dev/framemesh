import { expect, test } from 'vitest';
import { formatCkb, formatCkbExact, formatCkbShort, formatDuration, formatExact, formatMetric, formatMs, formatPaid, formatRelative, formatSize, formatUtcMinute, paymentTotals, shortHex, workerLabel } from './format.ts';

test('formatCkb: exactly two decimals, round to nearest, tiny amounts do not become zero', () => {
  expect(formatCkb(15_000_000)).toBe('0.15');
  expect(formatCkb(100_000_000)).toBe('1.00');
  expect(formatCkb(22_500_000)).toBe('0.23');
  expect(formatCkb(99_984_985_000)).toBe('999.85');
  expect(formatCkb(0)).toBe('0.00');
  expect(formatCkb(1)).toBe('<0.01');
  expect(formatCkb(499_999)).toBe('<0.01');
  expect(formatCkb(500_000)).toBe('0.01');
  expect(formatCkb(-15_750_000)).toBe('-0.16');
  expect(formatCkb(-1)).toBe('>-0.01');
});

test('formatCkbExact: whole shannon without loss of precision', () => {
  expect(formatCkbExact(99_984_985_000)).toBe('999.84985');
  expect(formatCkbExact(1)).toBe('0.00000001');
  expect(formatCkbExact(100_000_000)).toBe('1.00');
});

test('formatCkbShort delegates to formatCkb: one precision', () => {
  expect(formatCkbShort(99_984_985_000, 4)).toBe(formatCkb(99_984_985_000));
});

test('formatRelative: just now, min, h, d; future is just now; non-date as is', () => {
  const now = Date.parse('2026-12-18T21:27:00Z');
  expect(formatRelative('2026-12-18T21:26:30Z', now)).toBe('just now');
  expect(formatRelative(now + 5000, now)).toBe('just now');
  expect(formatRelative(now - 4 * 60_000, now)).toBe('4 min ago');
  expect(formatRelative(now - 59 * 60_000, now)).toBe('59 min ago');
  expect(formatRelative(now - 2 * 3_600_000 - 1, now)).toBe('2 h ago');
  expect(formatRelative('2026-12-15T21:27:00Z', now)).toBe('3 d ago');
  expect(formatRelative('yesterday', now)).toBe('yesterday');
});

test('formatExact: UTC to the minute from a string and from ms', () => {
  expect(formatExact('2026-12-18T21:27:59Z')).toBe('2026-12-18 21:27Z');
  expect(formatExact(Date.parse('2026-12-18T21:27:00Z'))).toBe('2026-12-18 21:27Z');
});

test('shortHex: shortens long values, leaves short ones', () => {
  expect(shortHex('0x02ab34cd56ef78909f3c')).toBe('0x02ab…9f3c');
  expect(shortHex('0x02ab')).toBe('0x02ab');
});

test('formatMetric: three decimals, null/undefined -> dash', () => {
  expect([formatMetric(0.99876), formatMetric(null), formatMetric(undefined)]).toEqual(['0.999', '—', '—']);
});

test('formatMs: fractional ms are rounded', () => {
  expect(formatMs(11.734918000000022)).toBe('12');
  expect(formatMs(2335)).toBe('2335');
});

test('formatPaid: price + fee; no price -> dash', () => {
  expect(formatPaid(15_000_000, 250_000)).toBe('0.15');
  expect(formatPaid(15_000_000, 7_500_000)).toBe('0.23');
  expect(formatPaid(15_000_000, undefined)).toBe('0.15');
  expect(formatPaid(null, 250_000)).toBe('—');
});

test('workerLabel', () => expect(workerLabel('w2')).toBe('W2'));

test('shortHex: head is at least 0x + 8 hex, middle is cut', () => {
  const h = '0x' + 'ab'.repeat(32);
  expect(shortHex(h, 10, 6)).toBe('0xabababab…ababab');
  expect(shortHex(h, 10, 6)).toMatch(/^0x[0-9a-f]{8}…[0-9a-f]{6}$/);
});

test('paymentTotals: Paid = price + fee per frame, fee as an exact sum; no price -> paid null', () => {
  const rows = [{ fee: 15_000_000 }, { fee: 5_000_000 }, {}];
  expect(paymentTotals(rows, 100_000_000)).toEqual({ frames: 3, paid: 320_000_000, fee: 20_000_000 });
  expect(paymentTotals(rows, null).paid).toBeNull();
  expect(paymentTotals([], 1)).toEqual({ frames: 0, paid: 0, fee: 0 });
});

test('formatUtcMinute: UTC to the minute; a non-date stays as is', () => {
  expect(formatUtcMinute('2026-12-16T10:42:30Z')).toBe('2026-12-16 10:42Z');
  expect(formatUtcMinute('yesterday')).toBe('yesterday');
});

test('formatSize: KB (at least 1) and MB with one decimal', () => {
  expect(formatSize(1)).toBe('1 KB');
  expect(formatSize(2048)).toBe('2 KB');
  expect(formatSize(1.5 * 1024 * 1024)).toBe('1.5 MB');
});

test('formatDuration: seconds, minutes with seconds, hours', () => {
  expect(formatDuration(0)).toBe('0 s');
  expect(formatDuration(52_600)).toBe('53 s');
  expect(formatDuration(172_536)).toBe('2 min 53 s');
  expect(formatDuration(120_000)).toBe('2 min');
  expect(formatDuration(3_725_000)).toBe('1 h 02 min');
  expect(formatDuration(-5)).toBe('0 s');
});
