// Таблица маршрутов сайта (ADR-0021). Чистый модуль: без DOM, `matchRoute` и адреса — отсюда.
import { JOB_ID_RE } from '@framemesh/protocol';

export type Route =
  | { name: 'landing' }
  | { name: 'guide' }
  | { name: 'overview' }
  | { name: 'new' }
  | { name: 'renders' }
  | { name: 'job'; id: string }
  | { name: 'replay'; run: string | null }
  | { name: 'network' }
  | { name: 'addon' }
  | { name: 'not-found' };

const STATIC: Record<string, Route> = {
  '/': { name: 'landing' },
  '/guide': { name: 'guide' },
  '/app': { name: 'overview' },
  '/app/new': { name: 'new' },
  '/app/renders': { name: 'renders' },
  '/app/replay': { name: 'replay', run: null },
  '/app/network': { name: 'network' },
  '/app/addon': { name: 'addon' },
};

/** Сегмент пути после decodeURIComponent; пустой или битый — не сегмент. */
function segment(s: string): string | null {
  try {
    const v = decodeURIComponent(s);
    return v || null;
  } catch {
    return null;
  }
}

/** Страница по пути. Завершающий `/` не важен; `:id` и `:run` не проверяются по JOB_ID_RE — это дело страницы. */
export function matchRoute(pathname: string): Route {
  const p = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const fixed = STATIC[p];
  if (fixed) return fixed;
  const m = /^\/app\/(renders|replay)\/([^/]+)$/.exec(p);
  const v = m && segment(m[2]!);
  if (!m || !v) return { name: 'not-found' };
  return m[1] === 'renders' ? { name: 'job', id: v } : { name: 'replay', run: v };
}

export const renderHref = (id: string) => `/app/renders/${encodeURIComponent(id)}`;

/** `/app/replay[/<run>][?speed=<speed>]` */
export const replayHref = (run?: string | null, speed?: number | string | null) =>
  `/app/replay${run ? `/${encodeURIComponent(run)}` : ''}${speed != null && speed !== '' ? `?speed=${encodeURIComponent(String(speed))}` : ''}`;

/** Старые ссылки на корень: `?mode=replay[&run=][&speed=]`, `?job=<id>`. Новый адрес или null, если ссылка не старая. */
export function legacyRedirect(search: string): string | null {
  const q = new URLSearchParams(search);
  if (q.get('mode') === 'replay') {
    const run = q.get('run');
    return replayHref(run && JOB_ID_RE.test(run) ? run : null, q.get('speed'));
  }
  const job = q.get('job');
  if (!job) return null;
  return JOB_ID_RE.test(job) ? renderHref(job) : '/app/renders';
}
