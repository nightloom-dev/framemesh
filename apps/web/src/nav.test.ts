import { describe, expect, it } from 'vitest';
import { internalHref, type AnchorLike, type ClickLike } from './nav.tsx';

const O = 'https://fm.test';
const click: ClickLike = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const a = (href: string, o: { target?: string; download?: boolean } = {}): AnchorLike => ({ href, target: o.target ?? '', hasAttribute: (n) => n === 'download' && !!o.download });

describe('internalHref', () => {
  it('своя ссылка на известную страницу — путь с query', () => {
    expect(internalHref(click, a(`${O}/app/new`), O)).toBe('/app/new');
    expect(internalHref(click, a(`${O}/app/replay?speed=20`), O)).toBe('/app/replay?speed=20');
  });
  it('модификаторы, не левая кнопка, preventDefault — не наше', () => {
    for (const ev of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
      expect(internalHref({ ...click, ...ev }, a(`${O}/app`), O), JSON.stringify(ev)).toBeNull();
    }
  });
  it('target, download, чужой origin, неизвестный путь — не наше', () => {
    expect(internalHref(click, a(`${O}/app`, { target: '_blank' }), O)).toBeNull();
    expect(internalHref(click, a(`${O}/framemesh_addon.py`, { download: true }), O)).toBeNull();
    expect(internalHref(click, a('https://other.test/app'), O)).toBeNull();
    expect(internalHref(click, a(`${O}/framemesh_addon.py`), O)).toBeNull();
    expect(internalHref(click, a(`${O}/replay/index.json`), O)).toBeNull();
    expect(internalHref(click, a('not a url'), O)).toBeNull();
  });
});
