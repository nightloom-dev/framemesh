import { describe, expect, it } from 'vitest';
import { legacyRedirect, matchRoute, renderHref, replayHref } from './routes.ts';

describe('matchRoute', () => {
  it('таблица ADR-0021', () => {
    const names = ['/', '/guide', '/app', '/app/new', '/app/renders', '/app/replay', '/app/network', '/app/addon'].map((p) => matchRoute(p).name);
    expect(names).toEqual(['landing', 'guide', 'overview', 'new', 'renders', 'replay', 'network', 'addon']);
    expect(matchRoute('/app/replay')).toEqual({ name: 'replay', run: null });
  });
  it(':id и :run — один сегмент после decodeURIComponent', () => {
    expect(matchRoute('/app/renders/job-1')).toEqual({ name: 'job', id: 'job-1' });
    expect(matchRoute('/app/replay/synthetic')).toEqual({ name: 'replay', run: 'synthetic' });
    expect(matchRoute('/app/renders/a%20b')).toEqual({ name: 'job', id: 'a b' });
  });
  it('негодный id не отбрасывается: страница джоба покажет сообщение', () => {
    expect(matchRoute('/app/renders/..%2Fx')).toEqual({ name: 'job', id: '../x' });
    expect(matchRoute('/app/renders/%2e%2e')).toEqual({ name: 'job', id: '..' });
  });
  it('неизвестное — not-found', () => {
    for (const p of ['/nope', '/app/nope', '/app/renders//', '/app/renders/a/b', '/app/renders/%E0%A4%A', '/app/new/x', '/guide/x', '/replay/x']) {
      expect(matchRoute(p), p).toEqual({ name: 'not-found' });
    }
  });
  it('завершающий / не мешает', () => {
    expect(matchRoute('/app/')).toEqual({ name: 'overview' });
    expect(matchRoute('/app/renders/j1/')).toEqual({ name: 'job', id: 'j1' });
  });
});

describe('адреса', () => {
  it('renderHref и replayHref кодируют сегмент', () => {
    expect(renderHref('job-1')).toBe('/app/renders/job-1');
    expect(renderHref('a b')).toBe('/app/renders/a%20b');
    expect(replayHref()).toBe('/app/replay');
    expect(replayHref('r1')).toBe('/app/replay/r1');
    expect(replayHref(null, 20)).toBe('/app/replay?speed=20');
    expect(replayHref('r1', '0.5')).toBe('/app/replay/r1?speed=0.5');
  });
  it('адрес разбирается обратно', () => {
    expect(matchRoute(renderHref('a b/c'))).toEqual({ name: 'job', id: 'a b/c' });
  });
});

describe('legacyRedirect', () => {
  it('?mode=replay → /app/replay с run и speed', () => {
    expect(legacyRedirect('?mode=replay')).toBe('/app/replay');
    expect(legacyRedirect('?mode=replay&speed=20')).toBe('/app/replay?speed=20');
    expect(legacyRedirect('?mode=replay&run=r1&speed=20')).toBe('/app/replay/r1?speed=20');
    expect(legacyRedirect('?mode=replay&run=')).toBe('/app/replay');
    expect(legacyRedirect('?mode=replay&run=..&speed=20')).toBe('/app/replay?speed=20');
    expect(legacyRedirect('?mode=replay&run=a%2Fb')).toBe('/app/replay');
  });
  it('?job= годный → страница джоба, негодный → список', () => {
    expect(legacyRedirect('?job=job-1')).toBe('/app/renders/job-1');
    for (const bad of ['..', 'a%2Fb', 'a b', 'x'.repeat(65)]) expect(legacyRedirect(`?job=${bad}`), bad).toBe('/app/renders');
  });
  it('не старая ссылка — null', () => {
    for (const s of ['', '?speed=3', '?mode=live', '?job=']) expect(legacyRedirect(s), s).toBeNull();
  });
});
