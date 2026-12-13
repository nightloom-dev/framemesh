import { describe, expect, it } from 'vitest';
import { parseSessionQuery, replayBase, resolveRun, withJob } from './session-logic.ts';

describe('session-logic', () => {
  it('режим и run из query', () => {
    expect(parseSessionQuery('')).toEqual({ mode: 'live', run: null, jobId: null });
    expect(parseSessionQuery('?mode=replay&run=r1')).toEqual({ mode: 'replay', run: 'r1', jobId: null });
    expect(parseSessionQuery('?mode=bogus').mode).toBe('live');
  });
  it('job восстанавливается из ?job', () => {
    expect(parseSessionQuery('?job=abc').jobId).toBe('abc');
    expect(parseSessionQuery('?job=').jobId).toBeNull();
  });
  it('run: ?run важнее default из index.json', () => {
    expect(resolveRun('mine', { default: 'synthetic' })).toBe('mine');
    expect(resolveRun(null, { default: 'synthetic' })).toBe('synthetic');
    expect(resolveRun(null, {})).toBeNull();
    expect(resolveRun(null, null)).toBeNull();
    expect(replayBase('a b')).toBe('/replay/a%20b');
  });
  it('withJob сохраняет остальные параметры', () => {
    expect(withJob('', 'j1')).toBe('?job=j1');
    expect(withJob('?x=1&job=old', 'j2')).toBe('?x=1&job=j2');
    expect(withJob('?job=j', null)).toBe('');
  });
});
