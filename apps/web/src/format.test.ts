import { expect, test } from 'vitest';
import { formatCkb, formatCkbExact, formatCkbShort, formatDuration, formatExact, formatMetric, formatMs, formatPaid, formatRelative, formatSize, formatUtcMinute, paymentTotals, shortHex, workerLabel } from './format.ts';

test('formatCkb: ровно два знака, округление до ближайшего, мелочь не становится нулём', () => {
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

test('formatCkbExact: целые shannon без потери точности', () => {
  expect(formatCkbExact(99_984_985_000)).toBe('999.84985');
  expect(formatCkbExact(1)).toBe('0.00000001');
  expect(formatCkbExact(100_000_000)).toBe('1.00');
});

test('formatCkbShort делегирует formatCkb: одна точность', () => {
  expect(formatCkbShort(99_984_985_000, 4)).toBe(formatCkb(99_984_985_000));
});

test('formatRelative: just now, min, h, d; будущее — just now; не дата как есть', () => {
  const now = Date.parse('2026-12-18T21:27:00Z');
  expect(formatRelative('2026-12-18T21:26:30Z', now)).toBe('just now');
  expect(formatRelative(now + 5000, now)).toBe('just now');
  expect(formatRelative(now - 4 * 60_000, now)).toBe('4 min ago');
  expect(formatRelative(now - 59 * 60_000, now)).toBe('59 min ago');
  expect(formatRelative(now - 2 * 3_600_000 - 1, now)).toBe('2 h ago');
  expect(formatRelative('2026-12-15T21:27:00Z', now)).toBe('3 d ago');
  expect(formatRelative('вчера', now)).toBe('вчера');
});

test('formatExact: UTC до минуты из строки и мс', () => {
  expect(formatExact('2026-12-18T21:27:59Z')).toBe('2026-12-18 21:27Z');
  expect(formatExact(Date.parse('2026-12-18T21:27:00Z'))).toBe('2026-12-18 21:27Z');
});

test('shortHex: сокращает длинное, короткое не трогает', () => {
  expect(shortHex('0x02ab34cd56ef78909f3c')).toBe('0x02ab…9f3c');
  expect(shortHex('0x02ab')).toBe('0x02ab');
});

test('formatMetric: три знака, null/undefined — прочерк', () => {
  expect([formatMetric(0.99876), formatMetric(null), formatMetric(undefined)]).toEqual(['0.999', '—', '—']);
});

test('formatMs: дробные мс округляются', () => {
  expect(formatMs(11.734918000000022)).toBe('12');
  expect(formatMs(2335)).toBe('2335');
});

test('formatPaid: цена + комиссия; нет цены — прочерк', () => {
  expect(formatPaid(15_000_000, 250_000)).toBe('0.15');
  expect(formatPaid(15_000_000, 7_500_000)).toBe('0.23');
  expect(formatPaid(15_000_000, undefined)).toBe('0.15');
  expect(formatPaid(null, 250_000)).toBe('—');
});

test('workerLabel', () => expect(workerLabel('w2')).toBe('W2'));

test('shortHex: начало не короче 0x + 8 hex, середина вырезана', () => {
  const h = '0x' + 'ab'.repeat(32);
  expect(shortHex(h, 10, 6)).toBe('0xabababab…ababab');
  expect(shortHex(h, 10, 6)).toMatch(/^0x[0-9a-f]{8}…[0-9a-f]{6}$/);
});

test('paymentTotals: Paid = цена + комиссия на кадр, комиссия точной суммой; нет цены — paid null', () => {
  const rows = [{ fee: 15_000_000 }, { fee: 5_000_000 }, {}];
  expect(paymentTotals(rows, 100_000_000)).toEqual({ frames: 3, paid: 320_000_000, fee: 20_000_000 });
  expect(paymentTotals(rows, null).paid).toBeNull();
  expect(paymentTotals([], 1)).toEqual({ frames: 0, paid: 0, fee: 0 });
});

test('formatUtcMinute: UTC до минуты; не дата остаётся как есть', () => {
  expect(formatUtcMinute('2026-12-16T10:42:30Z')).toBe('2026-12-16 10:42Z');
  expect(formatUtcMinute('вчера')).toBe('вчера');
});

test('formatSize: KB (не меньше 1) и MB с одним знаком', () => {
  expect(formatSize(1)).toBe('1 KB');
  expect(formatSize(2048)).toBe('2 KB');
  expect(formatSize(1.5 * 1024 * 1024)).toBe('1.5 MB');
});

test('formatDuration: секунды, минуты с секундами, часы', () => {
  expect(formatDuration(0)).toBe('0 s');
  expect(formatDuration(52_600)).toBe('53 s');
  expect(formatDuration(172_536)).toBe('2 min 53 s');
  expect(formatDuration(120_000)).toBe('2 min');
  expect(formatDuration(3_725_000)).toBe('1 h 02 min');
  expect(formatDuration(-5)).toBe('0 s');
});
