import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// INV-14 (ADR-0019), правило срока запроса (docs/modules/web.md): `fetch(` / `fetchFn(` — только в разрешённых файлах, и у каждого вызова есть signal.
const SRC = import.meta.dirname;
const ALLOWED = (f: string) => f === 'api.ts' || f === 'guide/guide.ts' || f === 'session.tsx' || /^source\/[^/]+\.ts$/.test(f);

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

/** Тексты аргументов каждого вызова `fetch(` / `fetchFn(` (до парной скобки). */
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

/** Единственные места, где init передаётся дальше как есть (signal внутри него проверен тестами api/session). */
const PASS_THROUGH: Record<string, string> = { 'api.ts': 'path, init', 'session.tsx': 'url, init' };

describe('каждый запрос web — со сроком (signal)', () => {
  const prod = files(SRC)
    .map((f) => relative(SRC, f))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => ({ f, text: readFileSync(join(SRC, f), 'utf8') }));

  it('токен fetch (вызов, window.fetch, const f = fetch) — только в разрешённых файлах', () => {
    expect(prod.filter(({ f, text }) => !ALLOWED(f) && /(?<![\w$])fetch(?![\w$])/.test(text)).map(({ f }) => f)).toEqual([]);
  });

  it('у каждого вызова есть signal (init — только в двух местах передачи дальше)', () => {
    const bad = prod.flatMap(({ f, text }) => fetchCalls(text).filter((a) => !/\bsignal\b/.test(a) && a.trim() !== PASS_THROUGH[f]).map((a) => `${f}: fetch(${a})`));
    expect(bad).toEqual([]);
  });

  it('проверка видит вызовы: в api.ts и source/ они есть', () => {
    const n = (name: string) => fetchCalls(prod.find((p) => p.f === name)!.text).length;
    expect(n('api.ts')).toBe(1);
    expect(n('source/live.ts')).toBeGreaterThan(0);
    expect(n('guide/guide.ts')).toBe(1);
  });

  it('разбор: вызов без signal ловится', () => {
    expect(fetchCalls('const r = await fetch(`/x/${a(b)}`);')).toEqual(['`/x/${a(b)}`']);
    expect(fetchCalls('x.fetch(u); myfetch(u); fetch(u, { signal })')).toEqual(['u', 'u, { signal }']);
    expect(fetchCalls('window.fetch(u); globalThis.fetch(u); self.fetch(u)')).toEqual(['u', 'u', 'u']);
  });
});
