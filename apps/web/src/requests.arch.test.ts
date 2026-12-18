import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// INV-14 (ADR-0019), request timeout rule (docs/modules/web.md): `fetch(` / `fetchFn(` only in allowed files, and every call has a signal.
const SRC = import.meta.dirname;
const ALLOWED = (f: string) => f === 'api.ts' || f === 'guide/guide.ts' || f === 'session.tsx' || /^source\/[^/]+\.ts$/.test(f);

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

/** Argument text of every `fetch(` / `fetchFn(` call (up to the matching parenthesis). */
export function fetchCalls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![\w$])(?:(?:globalThis|window|self)\.)?(?:fetch|fetchFn)\(/g)) {
    let depth = 1, i = m.index + m[0].length;
    const start = i;
    for (; i < text.length && depth > 0; i++) depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
    out.push(text.slice(start, i - 1));
  }
  return out;
}

/** The only places where init is passed through as is (its signal is covered by the api/session tests). */
const PASS_THROUGH: Record<string, string> = { 'api.ts': 'path, init', 'session.tsx': 'url, init' };

describe('every web request has a timeout (signal)', () => {
  const prod = files(SRC)
    .map((f) => relative(SRC, f))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => ({ f, text: readFileSync(join(SRC, f), 'utf8') }));

  it('fetch token (call, window.fetch, const f = fetch) only in allowed files', () => {
    expect(prod.filter(({ f, text }) => !ALLOWED(f) && /(?<![\w$])fetch(?![\w$])/.test(text)).map(({ f }) => f)).toEqual([]);
  });

  it('every call has a signal (bare init only at the two pass-through places)', () => {
    const bad = prod.flatMap(({ f, text }) => fetchCalls(text).filter((a) => !/\bsignal\b/.test(a) && a.trim() !== PASS_THROUGH[f]).map((a) => `${f}: fetch(${a})`));
    expect(bad).toEqual([]);
  });

  it('the check sees calls: api.ts and source/ have them', () => {
    const n = (name: string) => fetchCalls(prod.find((p) => p.f === name)!.text).length;
    expect(n('api.ts')).toBe(1);
    expect(n('source/live.ts')).toBeGreaterThan(0);
    expect(n('guide/guide.ts')).toBe(1);
  });

  it('parsing: a call without signal is caught', () => {
    expect(fetchCalls('const r = await fetch(`/x/${a(b)}`);')).toEqual(['`/x/${a(b)}`']);
    expect(fetchCalls('x.fetch(u); myfetch(u); fetch(u, { signal })')).toEqual(['u', 'u, { signal }']);
    expect(fetchCalls('window.fetch(u); globalThis.fetch(u); self.fetch(u)')).toEqual(['u', 'u', 'u']);
  });
});
