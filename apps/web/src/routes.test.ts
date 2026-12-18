import { describe, expect, it } from 'vitest';
import { isStudio, legacyRedirect, matchRoute, renderHref, replayHref } from './routes.ts';

describe('matchRoute', () => {
  it('new URLs', () => {
    expect(['/studio', '/guide', '/renders', '/network', '/addon'].map((p) => matchRoute(p).name)).toEqual(['studio', 'guide', 'renders', 'network', 'addon']);
    expect(matchRoute('/recording')).toEqual({ name: 'replay', run: null });
    expect(matchRoute('/studio/job-1')).toEqual({ name: 'job', id: 'job-1' });
    expect(matchRoute('/recording/synthetic')).toEqual({ name: 'replay', run: 'synthetic' });
    expect(matchRoute('/studio/a%20b')).toEqual({ name: 'job', id: 'a b' });
  });
  it('id is passed as is: invalid ids are handled by the page', () => {
    expect(matchRoute('/studio/..%2Fx')).toEqual({ name: 'job', id: '../x' });
    expect(matchRoute('/studio/%2e%2e')).toEqual({ name: 'job', id: '..' });
  });
  it('unknown paths -> not-found, legacy ones included', () => {
    for (const p of ['/nope', '/studio//', '/studio/a/b', '/studio/%E0%A4%A', '/guide/x', '/replay/x', '/app', '/app/new', '/app/renders/j1']) {
      expect(matchRoute(p).name, p).toBe('not-found');
    }
  });
  it('trailing slash does not matter', () => {
    expect(matchRoute('/studio/')).toEqual({ name: 'studio' });
    expect(matchRoute('/studio/j1/')).toEqual({ name: 'job', id: 'j1' });
  });
  it('isStudio: new render, render and recording', () => {
    expect(['/studio', '/studio/j', '/recording', '/renders', '/guide'].map((p) => isStudio(matchRoute(p)))).toEqual([true, true, true, false, false]);
  });
});

describe('URLs', () => {
  it('renderHref and replayHref', () => {
    expect(renderHref('job-1')).toBe('/studio/job-1');
    expect(renderHref('a b')).toBe('/studio/a%20b');
    expect(replayHref()).toBe('/recording');
    expect(replayHref('r1')).toBe('/recording/r1');
    expect(replayHref(null, 20)).toBe('/recording?speed=20');
    expect(replayHref('r1', '0.5')).toBe('/recording/r1?speed=0.5');
  });
});

describe('legacyRedirect', () => {
  it('root and legacy app sections', () => {
    expect(matchRoute('/')).toEqual({ name: 'landing' });
    expect(legacyRedirect('/', '')).toBeNull();
    expect(['/app', '/app/', '/app/new'].map((p) => legacyRedirect(p, ''))).toEqual(['/studio', '/studio', '/studio']);
    expect(['/app/renders', '/app/network', '/app/addon'].map((p) => legacyRedirect(p, ''))).toEqual(['/renders', '/network', '/addon']);
  });
  it('/app/renders/:id → /studio/:id, invalid id → /renders', () => {
    expect(legacyRedirect('/app/renders/job-1', '')).toBe('/studio/job-1');
    expect(legacyRedirect('/app/renders/..%2Fx', '')).toBe('/renders');
  });
  it('/app/replay[/run] → /recording with ?speed=', () => {
    expect(legacyRedirect('/app/replay', '')).toBe('/recording');
    expect(legacyRedirect('/app/replay', '?speed=20')).toBe('/recording?speed=20');
    expect(legacyRedirect('/app/replay/r1', '?speed=0.5')).toBe('/recording/r1?speed=0.5');
  });
  it('/?mode=replay → /recording with run and speed', () => {
    expect(legacyRedirect('/', '?mode=replay')).toBe('/recording');
    expect(legacyRedirect('/', '?mode=replay&speed=20')).toBe('/recording?speed=20');
    expect(legacyRedirect('/', '?mode=replay&run=r1&speed=20')).toBe('/recording/r1?speed=20');
    expect(legacyRedirect('/', '?mode=replay&run=')).toBe('/recording');
    expect(legacyRedirect('/', '?mode=replay&run=..&speed=20')).toBe('/recording?speed=20');
    expect(legacyRedirect('/', '?mode=replay&run=a%2Fb')).toBe('/recording');
  });
  it('/?job=<id> → /studio/<id>, invalid id → /renders', () => {
    expect(legacyRedirect('/', '?job=job-1')).toBe('/studio/job-1');
    for (const bad of ['..', 'a%2Fb', 'a b', 'x'.repeat(65)]) expect(legacyRedirect('/', `?job=${bad}`), bad).toBe('/renders');
  });
  it('foreign paths are not legacy', () => {
    expect(legacyRedirect('/nope', '')).toBeNull();
    expect(legacyRedirect('/app/nope', '')).toBeNull();
    expect(legacyRedirect('/app/renders/a/b', '')).toBeNull();
  });
});
