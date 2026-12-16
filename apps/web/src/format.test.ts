import { expect, test } from 'vitest';
import { formatCkb, formatCkbShort, formatMetric, formatMs, formatPaid, shortHex, workerLabel } from './format.ts';

test('formatCkb: целые shannon без потери точности', () => {
  expect(formatCkb(15_000_000)).toBe('0.15');
  expect(formatCkb(100_000_000)).toBe('1.00');
  expect(formatCkb(99_984_985_000)).toBe('999.84985');
  expect(formatCkb(1)).toBe('0.00000001');
  expect(formatCkb(0)).toBe('0.00');
  expect(formatCkb(-15_750_000)).toBe('-0.1575');
});

test('formatCkbShort: не больше 4 знаков, отбрасывание без округления вверх', () => {
  expect(formatCkbShort(99_984_985_000)).toBe('999.8498');
  expect(formatCkbShort(99_999_999)).toBe('0.9999');
  expect(formatCkbShort(15_000_000)).toBe('0.15');
  expect(formatCkbShort(100_000_000)).toBe('1.00');
  expect(formatCkbShort(1)).toBe('0.00');
  expect(formatCkbShort(0)).toBe('0.00');
  expect(formatCkbShort(-15_750_000)).toBe('-0.1575');
});

test('shortHex: сокращает длинное, короткое не трогает', () => {
  expect(shortHex('0x02ab34cd56ef78909f3c')).toBe('0x02ab…9f3c');
  expect(shortHex('0x02ab')).toBe('0x02ab');
});

test('formatMetric: три знака, null/undefined — прочерк', () => {
  expect([formatMetric(0.99876), formatMetric(null), formatMetric(undefined)]).toEqual(['0.999', '-', '-']);
});

test('formatMs: дробные мс округляются', () => {
  expect(formatMs(11.734918000000022)).toBe('12');
  expect(formatMs(2335)).toBe('2335');
});

test('formatPaid: цена + комиссия; нет цены — прочерк', () => {
  expect(formatPaid(15_000_000, 250_000)).toBe('0.1525');
  expect(formatPaid(15_000_000, undefined)).toBe('0.15');
  expect(formatPaid(null, 250_000)).toBe('-');
});

test('workerLabel', () => expect(workerLabel('w2')).toBe('W2'));
