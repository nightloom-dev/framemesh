// npm run export-replay -- <run> — копирует запись прогона replays/<run>/ в apps/web/public/replay/<run>/
// и делает её записью по умолчанию для режима Replay (SPEC §9.4); в index.json — какие файлы результата есть у
// записей. Формат записи — contracts/protocol.md.
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_ID_RE } from '@framemesh/protocol';
import type { ReplayIndex, ReplayManifest } from '@framemesh/protocol';

const ROOT = join(import.meta.dirname, '..');
const MAX_BYTES = 30 * 1024 * 1024; // SPEC §9.4: запись до ~30 МБ

export function dirSize(dir: string): number {
  return (readdirSync(dir, { recursive: true }) as string[])
    .map((f) => statSync(join(dir, f)))
    .reduce((sum, s) => sum + (s.isFile() ? s.size : 0), 0);
}

/** Копирует запись и возвращает её размер в байтах. Бросает, если запись неполная или слишком большая. */
export function exportReplay(run: string, from = join(ROOT, 'replays'), to = join(ROOT, 'apps/web/public/replay')): number {
  if (!JOB_ID_RE.test(run)) throw new Error(`bad run name: ${run}`);
  const src = join(from, run);
  for (const f of ['manifest.json', 'events.jsonl', 'metrics.jsonl', 'blobs', 'refs']) {
    if (!existsSync(join(src, f))) throw new Error(`${src}: нет ${f}`);
  }
  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8')) as ReplayManifest;
  if (manifest.version !== 1) throw new Error(`${src}: неизвестная версия записи ${String(manifest.version)}`);
  const bytes = dirSize(src);
  if (bytes > MAX_BYTES) throw new Error(`${src}: ${(bytes / 1e6).toFixed(1)} МБ > 30 МБ — уменьши разрешение сцены`);
  const dst = join(to, run);
  rmSync(dst, { recursive: true, force: true });
  // *.tmp — недописанный файл результата: coordinator остановили, пока он писал output.* (framemesh-ykp.16)
  cpSync(src, dst, { recursive: true, filter: (f) => !f.endsWith('.tmp') });
  // какие файлы результата есть у каждой записи: web берёт это отсюда и не проверяет их запросами (404 — ошибка в Console)
  const outputs = Object.fromEntries(
    readdirSync(to, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => [d.name, (['mp4', 'zip'] as const).filter((x) => existsSync(join(to, d.name, `output.${x}`)))] as const)
      .filter(([, files]) => files.length),
  );
  const index: ReplayIndex = { default: run, ...(Object.keys(outputs).length ? { outputs } : {}) };
  writeFileSync(join(to, 'index.json'), `${JSON.stringify(index)}\n`);
  return dirSize(dst);
}

if (import.meta.main) {
  const run = process.argv[2];
  if (!run) {
    console.error('usage: npm run export-replay -- <run>   (каталог replays/<run>/)');
    process.exit(2);
  }
  const bytes = exportReplay(run);
  console.log(`replays/${run} → apps/web/public/replay/${run} (${(bytes / 1e6).toFixed(1)} МБ), default = ${run}`);
}
