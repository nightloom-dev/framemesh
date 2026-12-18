// npm run export-replay -- <run> — copies the run recording replays/<run>/ to apps/web/public/replay/<run>/
// and makes it the default recording for Replay mode (SPEC §9.4); index.json lists which result files each
// recording has. Recording format: contracts/protocol.md.
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_ID_RE } from '@framemesh/protocol';
import type { ReplayIndex, ReplayManifest } from '@framemesh/protocol';

const ROOT = join(import.meta.dirname, '..');
const MAX_BYTES = 30 * 1024 * 1024; // SPEC §9.4: recording up to ~30 MB

export function dirSize(dir: string): number {
  return (readdirSync(dir, { recursive: true }) as string[])
    .map((f) => statSync(join(dir, f)))
    .reduce((sum, s) => sum + (s.isFile() ? s.size : 0), 0);
}

/** Copies the recording and returns its size in bytes. Throws if the recording is incomplete or too large. */
export function exportReplay(run: string, from = join(ROOT, 'replays'), to = join(ROOT, 'apps/web/public/replay')): number {
  if (!JOB_ID_RE.test(run)) throw new Error(`bad run name: ${run}`);
  const src = join(from, run);
  for (const f of ['manifest.json', 'events.jsonl', 'metrics.jsonl', 'blobs', 'refs']) {
    if (!existsSync(join(src, f))) throw new Error(`${src}: missing ${f}`);
  }
  const manifest = JSON.parse(readFileSync(join(src, 'manifest.json'), 'utf8')) as ReplayManifest;
  if (manifest.version !== 1) throw new Error(`${src}: unknown recording version ${String(manifest.version)}`);
  const bytes = dirSize(src);
  if (bytes > MAX_BYTES) throw new Error(`${src}: ${(bytes / 1e6).toFixed(1)} MB > 30 MB — lower the scene resolution`);
  const dst = join(to, run);
  rmSync(dst, { recursive: true, force: true });
  // *.tmp is an unfinished result file: coordinator was stopped while writing output.* (framemesh-ykp.16)
  cpSync(src, dst, { recursive: true, filter: (f) => !f.endsWith('.tmp') });
  // which result files each recording has: web reads this here instead of probing with requests (a 404 is a Console error)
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
    console.error('usage: npm run export-replay -- <run>   (directory replays/<run>/)');
    process.exit(2);
  }
  const bytes = exportReplay(run);
  console.log(`replays/${run} → apps/web/public/replay/${run} (${(bytes / 1e6).toFixed(1)} MB), default = ${run}`);
}
