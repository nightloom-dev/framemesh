import { expect, test } from 'vitest';
import { statusTone, statusWord } from './status.ts';

test('statusWord: одно слово на состояние рендера', () => {
  expect(['queued', 'running', 'paused', 'done', 'cancelled', 'draft'].map(statusWord)).toEqual(['running', 'running', 'paused', 'complete', 'stopped', 'draft']);
  expect(['committed', 'failed', 'toString'].map(statusWord)).toEqual(['committed', 'failed', 'toString']);
});

test('statusTone: красным — только ошибка', () => {
  expect(['failed', 'error'].map(statusTone)).toEqual(['danger', 'danger']);
  expect(['done', 'running', 'paused', 'queued', 'cancelled', null, undefined, '', 'toString'].map(statusTone)).toEqual(Array(9).fill('neutral'));
});
