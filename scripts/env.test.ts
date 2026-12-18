// AC-32: every environment variable used in code is in .env.example (SPEC §10.4).
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const SKIP = /(^|\/)(node_modules|dist|\.longhaul|\.claude|test-results|playwright-report)(\/|$)/;
// Set by the environment, not by us: CI by GitHub Actions, NODE_ENV by tools, MODE/DEV/PROD/SSR/BASE_URL by Vite.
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

const NAME = '[A-Z][A-Z0-9_]*';
const DIRECT = new RegExp(`(?:process\\.env|import\\.meta\\.env)(?:\\.(${NAME})|\\[['"](${NAME})['"]\\])`, 'g');
// Configs read the environment indirectly: via their own env parameter (env.X) and helpers taking a string name
// (get('X'), need(`FNN_${role}_RPC`)). Any call with a string name as its first argument counts as a helper
// in a file that reads env[name]. Test files are excluded: the test itself sets their variables.
const LOCAL = new RegExp(`\\benv(?:\\.(${NAME})|\\[['"](${NAME})['"]\\])`, 'g');
const BY_NAME = new RegExp(`\\b\\w+\\(\\s*(?:'(${NAME})'|"(${NAME})"|\`([A-Z0-9_]*\\$\\{[^}\`]*\\}[A-Z0-9_]*)\`)`, 'g');
const READS_BY_NAME = /\benv\[\s*[a-z]\w*\s*\]/;
const TEST_FILE = /\.test\.|(^|\/)(test|e2e)\//;
const SIGNAL = /^SIG[A-Z]+$/;

/** Environment variable names in a file's text; a template name (`FNN_${role}_RPC`) becomes /^FNN_.+_RPC$/. */
export function envNames(text: string, file: string): (string | RegExp)[] {
  const test = TEST_FILE.test(file);
  // LOCAL also covers process.env.X and import.meta.env.X
  const out: (string | RegExp)[] = [...text.matchAll(test ? DIRECT : LOCAL)].map((m) => m[1] ?? m[2]!);
  if (!test && READS_BY_NAME.test(text)) {
    for (const m of text.matchAll(BY_NAME)) out.push(m[1] ?? m[2] ?? new RegExp(`^${m[3]!.replace(/\$\{[^}]*\}/, '.+')}$`));
  }
  return out.filter((v) => typeof v !== 'string' || !SIGNAL.test(v)); // kill('SIGINT') is not an env var
}

test('envNames sees direct reads, the env parameter, by-name helpers and template names', () => {
  const config = "const get = (name: string) => env[name]; get('A_B'); need(\"C\"); int('D_1', '5', 1, 9); env.E; need(`FNN_${r.toUpperCase()}_RPC`); fail('x'); kill('SIGINT');";
  expect(envNames(config, 'apps/x/src/config.ts')).toEqual(['E', 'A_B', 'C', 'D_1', /^FNN_.+_RPC$/]);
  expect(envNames("process.env.P; import.meta.env['Q']; label('NOT_ENV')", 'apps/x/src/a.ts')).toEqual(['P', 'Q']);
  expect(envNames("env.STANDIN; get('T'); env[name]; process.env.R", 'apps/x/test/stand-in.ts')).toEqual(['R']);
});

test('every environment variable used in code is in .env.example', () => {
  const declared = [...readFileSync(join(ROOT, '.env.example'), 'utf8').matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!);
  const used = codeFiles()
    .filter((f) => f !== 'scripts/env.test.ts') // sample names from the test above
    .flatMap((f) => envNames(readFileSync(join(ROOT, f), 'utf8'), f).map((v) => [v, f] as const));
  expect(used.length).toBeGreaterThan(0);
  const missing = used
    .filter(([v]) => (typeof v === 'string' ? !declared.includes(v) && !EXTERNAL.has(v) : !declared.some((d) => v.test(d))))
    .map(([v, f]) => `${v} (${f})`);
  expect([...new Set(missing)]).toEqual([]);
});
