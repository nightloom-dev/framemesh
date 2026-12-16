import { describe, expect, it } from 'vitest';
import { badIdMessage, metaFor, networkRetryMs, parseSpeed, replayBase, resolveRun } from './session-logic.ts';

describe('session-logic', () => {
  it('повтор /api/network: 5, 10, 20 с, потолок 30 с', () => {
    expect([0, 1, 2, 3, 4, 50].map(networkRetryMs)).toEqual([5000, 10000, 20000, 30000, 30000, 30000]);
  });
  it('speed: нет -> 1, число в границах 0.1…100, мусор -> 1', () => {
    const sp = parseSpeed;
    expect([sp(''), sp('?speed=20'), sp('?speed=0'), sp('?speed=-1'), sp('?speed=abc'), sp('?speed=1000')]).toEqual([1, 20, 0.1, 0.1, 1, 100]);
  });
  it('metaFor: мета другого джоба — нет (чужой anchor после смены джоба)', () => {
    const m = { jobId: 'A', anchor: { tx_hash: '0x1', status: 'pending' as const } };
    expect(metaFor(m, 'A')).toBe(m);
    expect(metaFor(m, 'B')).toBeNull();
    expect(metaFor(null, 'A')).toBeNull();
    const r = { jobId: null, anchor: null };
    expect(metaFor(r, null)).toBe(r);
  });
  it('текст ошибки негодного id: имя в кавычках, правило и предел', () => {
    expect(badIdMessage('job id', 'a/b')).toBe('Invalid job id "a/b": use letters, digits, - and _ (up to 64 characters)');
    expect(badIdMessage('recording name', '..')).toBe('Invalid recording name "..": use letters, digits, - and _ (up to 64 characters)');
  });
  it('run: ?run важнее default из index.json', () => {
    expect(resolveRun('mine', { default: 'synthetic' })).toBe('mine');
    expect(resolveRun(null, { default: 'synthetic' })).toBe('synthetic');
    expect(resolveRun(null, {})).toBeNull();
    expect(resolveRun(null, null)).toBeNull();
    expect(resolveRun('pudge-1', null)).toBe('pudge-1');
    expect(resolveRun(null, { default: 'pudge-1' })).toBe('pudge-1');
    expect(replayBase('a b')).toBe('/replay/a%20b');
  });
  it('имя записи не по JOB_ID_RE -> null (из ?run= и из default), без выхода из /replay/', () => {
    for (const bad of ['..', 'a/b', 'a b', '%2e%2e', '']) {
      expect(resolveRun(bad, { default: 'synthetic' }), bad).toBe(bad === '' ? 'synthetic' : null);
      expect(resolveRun(null, { default: bad }), bad).toBeNull();
    }
  });
});
