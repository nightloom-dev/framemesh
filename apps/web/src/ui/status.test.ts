import { expect, test } from 'vitest';
import { statusTone, statusWord } from './status.ts';

test('statusWord: one word per render state', () => {
  expect(['queued', 'running', 'paused', 'done', 'cancelled', 'draft'].map(statusWord)).toEqual(['running', 'running', 'paused', 'complete', 'stopped', 'draft']);
  expect(['committed', 'failed', 'toString'].map(statusWord)).toEqual(['committed', 'failed', 'toString']);
});

test('statusTone: only an error is red', () => {
  expect(['failed', 'error'].map(statusTone)).toEqual(['danger', 'danger']);
  expect(['done', 'running', 'paused', 'queued', 'cancelled', null, undefined, '', 'toString'].map(statusTone)).toEqual(Array(9).fill('neutral'));
});
