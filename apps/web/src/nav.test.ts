import { describe, expect, it } from 'vitest';
import { internalHref, isCurrent, type AnchorLike, type ClickLike } from './nav.tsx';

const O = 'https://fm.test';
const HERE = { pathname: '/', search: '', hash: '' };
const click: ClickLike = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const a = (href: string, o: { target?: string; download?: boolean } = {}): AnchorLike => ({ href, target: o.target ?? '', hasAttribute: (n) => n === 'download' && !!o.download });

describe('internalHref', () => {
  it('своя ссылка на известную страницу — путь с query', () => {
    expect(internalHref(click, a(`${O}/app/new`), O, HERE)).toBe('/app/new');
    expect(internalHref(click, a(`${O}/app/replay?speed=20`), O, HERE)).toBe('/app/replay?speed=20');
  });
  it('модификаторы, не левая кнопка, preventDefault — не наше', () => {
    for (const ev of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
      expect(internalHref({ ...click, ...ev }, a(`${O}/app`), O, HERE), JSON.stringify(ev)).toBeNull();
    }
  });
  it('target, download, чужой origin, неизвестный путь — не наше', () => {
    expect(internalHref(click, a(`${O}/app`, { target: '_blank' }), O, HERE)).toBeNull();
    expect(internalHref(click, a(`${O}/framemesh_addon.py`, { download: true }), O, HERE)).toBeNull();
    expect(internalHref(click, a('https://other.test/app'), O, HERE)).toBeNull();
    expect(internalHref(click, a(`${O}/framemesh_addon.py`), O, HERE)).toBeNull();
    expect(internalHref(click, a(`${O}/replay/index.json`), O, HERE)).toBeNull();
    expect(internalHref(click, a('not a url'), O, HERE)).toBeNull();
  });
  it('ссылка, отличная от текущего адреса только якорем, не перехватывается', () => {
    expect(internalHref(click, a(`${O}/#how`), O, HERE)).toBeNull();
    expect(internalHref(click, a(`${O}/?x=1#how`), O, { ...HERE, search: '?x=1' })).toBeNull();
    expect(internalHref(click, a(`${O}/#how`), O, { ...HERE, pathname: '/guide' })).toBe('/#how'); // другая страница — наша
    expect(internalHref(click, a(`${O}/`), O, HERE)).toBe('/'); // тот же адрес без якоря — наша (см. isCurrent)
  });
  it('isCurrent: совпадение с текущим адресом с query и якорем', () => {
    expect(isCurrent('/app/new', { pathname: '/app/new', search: '', hash: '' })).toBe(true);
    expect(isCurrent('/app/replay?speed=20', { pathname: '/app/replay', search: '?speed=20', hash: '' })).toBe(true);
    expect(isCurrent('/app/new', { pathname: '/app', search: '', hash: '' })).toBe(false);
    expect(isCurrent('/#how', { pathname: '/', search: '', hash: '' })).toBe(false);
  });
});
