// Router-less navigation (ADR-0021): pushState + subscription, one click interceptor for our own links.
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

/** Current page and query string (`?speed=` for Replay). */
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

/** The URL matches the current one: clicking such a link adds no history entry. */
export const isCurrent = (href: string, here: Here): boolean => href === here.pathname + here.search + here.hash;

/** Where a click should go: the path of our own link to a known page; otherwise null (the browser handles it, including scrolling to the `#how` anchor on the same page). */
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
  if (url.hash && url.pathname + url.search === here.pathname + here.search) return null; // differs only by anchor
  return url.pathname + url.search + url.hash;
}

/** One handler on document; returns the unsubscribe function. */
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
