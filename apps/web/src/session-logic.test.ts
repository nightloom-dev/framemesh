import { describe, expect, it } from 'vitest';
import { HttpError } from './api.ts';
import { badIdMessage, isJobNotFound, metaFor, networkRetryMs, parseSessionQuery, replayBase, resolveRun, withJob } from './session-logic.ts';

describe('session-logic', () => {
  it('повтор /api/network: 5, 10, 20 с, потолок 30 с', () => {
    expect([0, 1, 2, 3, 4, 50].map(networkRetryMs)).toEqual([5000, 10000, 20000, 30000, 30000, 30000]);
  });
  it('режим и run из query', () => {
    expect(parseSessionQuery('')).toEqual({ mode: 'live', run: null, jobId: null, badJob: null, speed: 1 });
    expect(parseSessionQuery('?mode=replay&run=r1')).toEqual({ mode: 'replay', run: 'r1', jobId: null, badJob: null, speed: 1 });
    expect(parseSessionQuery('?mode=bogus').mode).toBe('live');
  });
  it('speed: нет -> 1, число в границах 0.1…100, мусор -> 1', () => {
    const sp = (q: string) => parseSessionQuery(q).speed;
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
  it('job восстанавливается из ?job', () => {
    expect(parseSessionQuery('?job=abc').jobId).toBe('abc');
    expect(parseSessionQuery('?job=').jobId).toBeNull();
  });
  it('?job= не по JOB_ID_RE -> джоб не выбран (иначе `..` уводит запросы из /api/jobs/)', () => {
    for (const bad of ['..', 'a%2Fb', 'a/b', 'a b', 'x'.repeat(65)]) expect(parseSessionQuery(`?job=${bad}`).jobId, bad).toBeNull();
    expect(parseSessionQuery('?job=job-fake_1').jobId).toBe('job-fake_1');
  });
  it('негодный ?job= виден в badJob; текст ошибки: имя в кавычках, правило и предел', () => {
    expect(parseSessionQuery('?job=..').badJob).toBe('..');
    expect(parseSessionQuery('?job=ok').badJob).toBeNull();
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
  it('withJob сохраняет остальные параметры', () => {
    expect(withJob('', 'j1')).toBe('?job=j1');
    expect(withJob('?x=1&job=old', 'j2')).toBe('?x=1&job=j2');
    expect(withJob('?job=j', null)).toBe('');
  });
});

describe('isJobNotFound', () => {
  it('только 404 от coordinator-а; сбой сети, таймаут и 5xx — нет', () => {
    expect(isJobNotFound(new HttpError('Job not found', 404))).toBe(true);
    expect(isJobNotFound(new HttpError('Request failed (HTTP 502).', 502))).toBe(false);
    expect(isJobNotFound(new HttpError('Too many requests.', 429))).toBe(false);
    expect(isJobNotFound(new Error('Cannot reach the coordinator. Check your connection and try again.'))).toBe(false);
    expect(isJobNotFound(new DOMException('timeout', 'TimeoutError'))).toBe(false);
    expect(isJobNotFound(null)).toBe(false);
  });
});
