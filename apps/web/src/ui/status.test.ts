import { expect, test } from 'vitest';
import { statusTone } from './status.ts';

test('statusTone: цвет — только известному состоянию', () => {
  expect(['done', 'committed'].map(statusTone)).toEqual(['ok', 'ok']);
  expect(statusTone('failed')).toBe('danger');
  expect(['paused', 'pending'].map(statusTone)).toEqual(['warn', 'warn']);
  expect(statusTone('running')).toBe('active');
});

test('statusTone: очередь, отмена, нет статуса и чужое слово — нейтральная точка', () => {
  expect(['queued', 'cancelled', null, undefined, '', 'Forgotten by the stand', 'toString'].map(statusTone)).toEqual(Array(7).fill('neutral'));
});
