import { describe, expect, it } from 'vitest';
import { badIdMessage, metaFor, networkRetryMs, parseSpeed, replayBase, resolveRun } from './session-logic.ts';

describe('session-logic', () => {
  it('/api/network retry: 5, 10, 20 s, capped at 30 s', () => {
    expect([0, 1, 2, 3, 4, 50].map(networkRetryMs)).toEqual([5000, 10000, 20000, 30000, 30000, 30000]);
  });
  it('speed: missing -> 1, number within 0.1…100, garbage -> 1', () => {
    const sp = parseSpeed;
    expect([sp(''), sp('?speed=20'), sp('?speed=0'), sp('?speed=-1'), sp('?speed=abc'), sp('?speed=1000')]).toEqual([1, 20, 0.1, 0.1, 1, 100]);
  });
  it('metaFor: no meta from another job (stale anchor after a job switch)', () => {
    const m = { jobId: 'A', anchor: { tx_hash: '0x1', status: 'pending' as const } };
    expect(metaFor(m, 'A')).toBe(m);
    expect(metaFor(m, 'B')).toBeNull();
    expect(metaFor(null, 'A')).toBeNull();
    const r = { jobId: null, anchor: null };
    expect(metaFor(r, null)).toBe(r);
  });
  it('invalid id error text: quoted name, rule and limit', () => {
    expect(badIdMessage('job id', 'a/b')).toBe('Invalid job id "a/b": use letters, digits, - and _ (up to 64 characters)');
    expect(badIdMessage('recording name', '..')).toBe('Invalid recording name "..": use letters, digits, - and _ (up to 64 characters)');
  });
  it('run: ?run wins over default from index.json', () => {
    expect(resolveRun('mine', { default: 'synthetic' })).toBe('mine');
    expect(resolveRun(null, { default: 'synthetic' })).toBe('synthetic');
    expect(resolveRun(null, {})).toBeNull();
    expect(resolveRun(null, null)).toBeNull();
    expect(resolveRun('pudge-1', null)).toBe('pudge-1');
    expect(resolveRun(null, { default: 'pudge-1' })).toBe('pudge-1');
    expect(replayBase('a b')).toBe('/replay/a%20b');
  });
  it('recording name failing JOB_ID_RE -> null (from ?run= and from default), no escape from /replay/', () => {
    for (const bad of ['..', 'a/b', 'a b', '%2e%2e', '']) {
      expect(resolveRun(bad, { default: 'synthetic' }), bad).toBe(bad === '' ? 'synthetic' : null);
      expect(resolveRun(null, { default: bad }), bad).toBeNull();
    }
  });
});
