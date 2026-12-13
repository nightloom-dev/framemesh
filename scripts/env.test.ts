// AC-32: каждая переменная окружения из кода есть в .env.example (SPEC §10.4).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const SKIP = /(^|\/)(node_modules|dist|\.longhaul|\.claude|test-results|playwright-report)(\/|$)/;
// Ставит окружение, а не мы: CI — GitHub Actions, NODE_ENV — инструменты, MODE/DEV/PROD/SSR/BASE_URL — Vite.
const EXTERNAL = new Set(['CI', 'NODE_ENV', 'MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL']);

function codeFiles(): string[] {
  const top = readdirSync(ROOT).filter((f) => /\.(ts|js|cjs|mjs)$/.test(f));
  const nested = ['apps', 'packages', 'scripts', 'e2e', 'infra'].flatMap((d) => {
    try {
      return (readdirSync(join(ROOT, d), { recursive: true }) as string[]).map((f) => join(d, f));
    } catch {
      return [];
    }
  });
  return [...top, ...nested].filter((f) => /\.(tsx?|[cm]?js)$/.test(f) && !SKIP.test(f));
}

test('все переменные окружения из кода есть в .env.example', () => {
  const declared = new Set(
    [...readFileSync(join(ROOT, '.env.example'), 'utf8').matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]),
  );
  const used = new Map<string, string>();
  const re = /(?:process\.env|import\.meta\.env)(?:\.([A-Z][A-Z0-9_]*)|\[['"]([A-Z][A-Z0-9_]*)['"]\])/g;
  for (const f of codeFiles()) {
    for (const m of readFileSync(join(ROOT, f), 'utf8').matchAll(re)) used.set(m[1] ?? m[2]!, f);
  }
  expect(used.size).toBeGreaterThan(0);
  const missing = [...used].filter(([v]) => !declared.has(v) && !EXTERNAL.has(v)).map(([v, f]) => `${v} (${f})`);
  expect(missing).toEqual([]);
});
