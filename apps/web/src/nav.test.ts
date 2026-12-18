import { describe, expect, it } from 'vitest';
import { internalHref, isCurrent, type AnchorLike, type ClickLike } from './nav.tsx';

const O = 'https://fm.test';
const HERE = { pathname: '/studio', search: '', hash: '' };
const click: ClickLike = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const a = (href: string, o: { target?: string; download?: boolean } = {}): AnchorLike => ({ href, target: o.target ?? '', hasAttribute: (n) => n === 'download' && !!o.download });

describe('internalHref', () => {
  it('own link to a known page -> path with query', () => {
    expect(internalHref(click, a(`${O}/studio`), O, HERE)).toBe('/studio');
    expect(internalHref(click, a(`${O}/recording?speed=20`), O, HERE)).toBe('/recording?speed=20');
  });
  it('modifiers, non-left button, preventDefault -> not ours', () => {
    for (const ev of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
      expect(internalHref({ ...click, ...ev }, a(`${O}/studio`), O, HERE), JSON.stringify(ev)).toBeNull();
    }
  });
  it('target, download, foreign origin, unknown path -> not ours', () => {
    expect(internalHref(click, a(`${O}/studio`, { target: '_blank' }), O, HERE)).toBeNull();
    expect(internalHref(click, a(`${O}/framemesh_addon.py`, { download: true }), O, HERE)).toBeNull();
    expect(internalHref(click, a('https://other.test/studio'), O, HERE)).toBeNull();
    expect(internalHref(click, a(`${O}/framemesh_addon.py`), O, HERE)).toBeNull();
    expect(internalHref(click, a(`${O}/replay/index.json`), O, HERE)).toBeNull();
    expect(internalHref(click, a('not a url'), O, HERE)).toBeNull();
  });
  it('a link that differs from the current URL only by anchor is not intercepted', () => {
    expect(internalHref(click, a(`${O}/studio#how`), O, HERE)).toBeNull();
    expect(internalHref(click, a(`${O}/studio?x=1#how`), O, { ...HERE, search: '?x=1' })).toBeNull();
    expect(internalHref(click, a(`${O}/studio#how`), O, { ...HERE, pathname: '/guide' })).toBe('/studio#how'); // another page -> ours
    expect(internalHref(click, a(`${O}/studio`), O, HERE)).toBe('/studio'); // same URL without an anchor -> ours (see isCurrent)
  });
  it('isCurrent: matches the current URL including query and anchor', () => {
    expect(isCurrent('/studio', { pathname: '/studio', search: '', hash: '' })).toBe(true);
    expect(isCurrent('/recording?speed=20', { pathname: '/recording', search: '?speed=20', hash: '' })).toBe(true);
    expect(isCurrent('/studio', { pathname: '/guide', search: '', hash: '' })).toBe(false);
    expect(isCurrent('/studio#how', { pathname: '/studio', search: '', hash: '' })).toBe(false);
  });
});
