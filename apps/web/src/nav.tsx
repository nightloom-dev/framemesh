// Навигация без роутера (ADR-0021): pushState + подписка, один перехватчик кликов по своим ссылкам.
import { useMemo, useSyncExternalStore } from 'react';
import { matchRoute, type Route } from './routes.ts';

const EVENT = 'framemesh:navigate';

export function navigate(href: string): void {
  history.pushState(null, '', href);
  window.dispatchEvent(new Event(EVENT));
  window.scrollTo(0, 0);
}

const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener('popstate', cb);
    window.removeEventListener(EVENT, cb);
  };
};
const snapshot = () => location.pathname + location.search;

/** Текущая страница и query-строка (`?speed=` Replay). */
export function useRoute(): { route: Route; search: string } {
  const loc = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => {
    const i = loc.indexOf('?');
    return { route: matchRoute(i < 0 ? loc : loc.slice(0, i)), search: i < 0 ? '' : loc.slice(i) };
  }, [loc]);
}

export interface ClickLike {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}
export interface AnchorLike {
  href: string;
  target: string;
  hasAttribute(name: string): boolean;
}

export type Here = Pick<Location, 'pathname' | 'search' | 'hash'>;

/** Адрес совпадает с текущим: клик по такой ссылке не добавляет шаг в историю. */
export const isCurrent = (href: string, here: Here): boolean => href === here.pathname + here.search + here.hash;

/** Куда вести клик: путь своей ссылки на известную страницу; иначе null (браузер делает своё, в том числе прокрутку к якорю `#how` на этой же странице). */
export function internalHref(ev: ClickLike, a: AnchorLike, origin: string, here: Here): string | null {
  if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return null;
  if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return null;
  let url: URL;
  try {
    url = new URL(a.href);
  } catch {
    return null;
  }
  if (url.origin !== origin || matchRoute(url.pathname).name === 'not-found') return null;
  if (url.hash && url.pathname + url.search === here.pathname + here.search) return null; // отличается только якорем
  return url.pathname + url.search + url.hash;
}

/** Один обработчик на document; возвращает отписку. */
export function interceptLinks(): () => void {
  const onClick = (ev: MouseEvent) => {
    const a = (ev.target as Element | null)?.closest?.('a');
    const href = a && internalHref(ev, a, location.origin, location);
    if (!href) return;
    ev.preventDefault();
    if (isCurrent(href, location)) window.scrollTo(0, 0);
    else navigate(href);
  };
  document.addEventListener('click', onClick);
  return () => document.removeEventListener('click', onClick);
}
