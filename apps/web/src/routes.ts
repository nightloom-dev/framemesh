// Таблица маршрутов сайта (ADR-0023). Чистый модуль: без DOM, `matchRoute`, адреса и редиректы старых ссылок — отсюда.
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

/** Сегмент пути после decodeURIComponent; пустой или битый — не сегмент. */
function segment(s: string): string | null {
  try {
    const v = decodeURIComponent(s);
    return v || null;
  } catch {
    return null;
  }
}

const trim = (pathname: string) => (pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname);

/** Страница по пути. Завершающий `/` не важен; `:id` и `:run` не проверяются по JOB_ID_RE — это дело страницы. */
export function matchRoute(pathname: string): Route {
  const p = trim(pathname);
  const fixed = STATIC[p];
  if (fixed) return fixed;
  const m = /^\/(studio|recording)\/([^/]+)$/.exec(p);
  const v = m && segment(m[2]!);
  if (!m || !v) return { name: 'not-found' };
  return m[1] === 'studio' ? { name: 'job', id: v } : { name: 'replay', run: v };
}

/** Экраны Studio: новый рендер, рендер, запись. */
export const isStudio = (r: Route): boolean => r.name === 'studio' || r.name === 'job' || r.name === 'replay';

export const renderHref = (id: string) => `/studio/${encodeURIComponent(id)}`;

/** `/recording[/<run>][?speed=<speed>]` */
export const replayHref = (run?: string | null, speed?: number | string | null) =>
  `/recording${run ? `/${encodeURIComponent(run)}` : ''}${speed != null && speed !== '' ? `?speed=${encodeURIComponent(String(speed))}` : ''}`;

/** Годное имя записи или id рендера из сегмента; иначе null (ссылка уходит на список, не на страницу с ошибкой). */
const goodId = (s: string): string | null => {
  const v = segment(s);
  return v && JOB_ID_RE.test(v) ? v : null;
};

/**
 * Старые адреса (ADR-0021, `/?mode=replay`, `/?job=`) → новый адрес для `location.replace`; null — адрес не старый.
 * Вызывается для путей, которых нет в таблице, и для лендинга `/` (старые `?mode=replay`, `?job=`).
 */
export function legacyRedirect(pathname: string, search: string): string | null {
  const p = trim(pathname);
  const q = new URLSearchParams(search);
  if (p === '/') {
    if (q.get('mode') === 'replay') return replayHref(q.get('run') && JOB_ID_RE.test(q.get('run')!) ? q.get('run') : null, q.get('speed'));
    const job = q.get('job');
    if (job) return JOB_ID_RE.test(job) ? renderHref(job) : '/renders';
    return null; // голый корень — лендинг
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
