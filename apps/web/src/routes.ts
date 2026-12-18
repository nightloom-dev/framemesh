// Site route table (ADR-0023). Pure module, no DOM: `matchRoute`, URLs and legacy link redirects live here.
import { JOB_ID_RE } from '@framemesh/protocol';

export type Route =
  | { name: 'landing' }
  | { name: 'studio' }
  | { name: 'job'; id: string }
  | { name: 'replay'; run: string | null }
  | { name: 'guide' }
  | { name: 'renders' }
  | { name: 'network' }
  | { name: 'addon' }
  | { name: 'not-found' };

const STATIC: Record<string, Route> = {
  '/': { name: 'landing' },
  '/studio': { name: 'studio' },
  '/recording': { name: 'replay', run: null },
  '/guide': { name: 'guide' },
  '/renders': { name: 'renders' },
  '/network': { name: 'network' },
  '/addon': { name: 'addon' },
};

/** Path segment after decodeURIComponent; empty or malformed is not a segment. */
function segment(s: string): string | null {
  try {
    const v = decodeURIComponent(s);
    return v || null;
  } catch {
    return null;
  }
}

const trim = (pathname: string) => (pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname);

/** Page for a path. A trailing `/` does not matter; `:id` and `:run` are not checked against JOB_ID_RE, that is up to the page. */
export function matchRoute(pathname: string): Route {
  const p = trim(pathname);
  const fixed = STATIC[p];
  if (fixed) return fixed;
  const m = /^\/(studio|recording)\/([^/]+)$/.exec(p);
  const v = m && segment(m[2]!);
  if (!m || !v) return { name: 'not-found' };
  return m[1] === 'studio' ? { name: 'job', id: v } : { name: 'replay', run: v };
}

/** Studio screens: new render, render, recording. */
export const isStudio = (r: Route): boolean => r.name === 'studio' || r.name === 'job' || r.name === 'replay';

export const renderHref = (id: string) => `/studio/${encodeURIComponent(id)}`;

/** `/recording[/<run>][?speed=<speed>]` */
export const replayHref = (run?: string | null, speed?: number | string | null) =>
  `/recording${run ? `/${encodeURIComponent(run)}` : ''}${speed != null && speed !== '' ? `?speed=${encodeURIComponent(String(speed))}` : ''}`;

/** Valid recording name or render id from a segment; otherwise null (the link goes to the list, not to an error page). */
const goodId = (s: string): string | null => {
  const v = segment(s);
  return v && JOB_ID_RE.test(v) ? v : null;
};

/**
 * Legacy URLs (ADR-0021, `/?mode=replay`, `/?job=`) → new URL for `location.replace`; null if the URL is not legacy.
 * Called for paths missing from the table and for the landing page `/` (legacy `?mode=replay`, `?job=`).
 */
export function legacyRedirect(pathname: string, search: string): string | null {
  const p = trim(pathname);
  const q = new URLSearchParams(search);
  if (p === '/') {
    if (q.get('mode') === 'replay') return replayHref(q.get('run') && JOB_ID_RE.test(q.get('run')!) ? q.get('run') : null, q.get('speed'));
    const job = q.get('job');
    if (job) return JOB_ID_RE.test(job) ? renderHref(job) : '/renders';
    return null; // bare root is the landing page
  }
  if (p === '/app' || p === '/app/new') return '/studio';
  if (p === '/app/renders' || p === '/app/network' || p === '/app/addon') return p.slice(4);
  if (p === '/app/replay') return replayHref(null, q.get('speed'));
  const m = /^\/app\/(renders|replay)\/([^/]+)$/.exec(p);
  if (!m) return null;
  const id = goodId(m[2]!);
  if (m[1] === 'renders') return id ? renderHref(id) : '/renders';
  return replayHref(id, q.get('speed'));
}
