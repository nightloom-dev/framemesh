// npm run metrics -- [run] — run metrics table (SPEC §10.3) for README and /guide: measured numbers only.
// Looks for metrics.jsonl in replays/<run>/, then in apps/web/public/replay/<run>/; no argument = the default recording.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { summarizeMetrics } from '@framemesh/protocol';
import type { FrameMetrics, MetricsSummary } from '@framemesh/protocol';

const ROOT = join(import.meta.dirname, '..');
const PUBLIC = join(ROOT, 'apps/web/public/replay');

export function readMetrics(file: string): FrameMetrics[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as FrameMetrics);
}

/** Markdown table, pasted as-is into README. */
export function metricsTable(s: MetricsSummary): string {
  // coordinator writes 0 when there is no measurement (the worker did not send one): show a dash, not zero
  const ms = (v: { p50: number; p95: number }) => (v.p95 === 0 ? '— | —' : `${Math.round(v.p50)} | ${Math.round(v.p95)}`);
  return [
    '| Metric | p50 | p95 |',
    '| --- | ---: | ---: |',
    `| Render, ms | ${ms(s.render_ms)} |`,
    `| Encrypt, ms | ${ms(s.encrypt_ms)} |`,
    `| Payment (send_payment → Success), ms | ${ms(s.payment_ms)} |`,
    `| Verify (SSIM + tile), ms | ${ms(s.verify_ms)} |`,
    '',
    `Frames: ${s.frames}, verified: ${s.passed} (${(s.success_rate * 100).toFixed(1)}%), ` +
      `avg blob: ${Math.round(s.blob_bytes_avg / 1024)} KiB, total fees: ${(s.fee_total / 1e8).toFixed(4)} CKB`,
  ].join('\n');
}

if (import.meta.main) {
  const run = process.argv[2] ?? (JSON.parse(readFileSync(join(PUBLIC, 'index.json'), 'utf8')) as { default: string }).default;
  const file = [join(ROOT, 'replays', run), join(PUBLIC, run)].map((d) => join(d, 'metrics.jsonl')).find((f) => existsSync(f));
  if (!file) {
    console.error(`metrics.jsonl for run "${run}" not found in replays/ or apps/web/public/replay/`);
    process.exit(1);
  }
  console.log(metricsTable(summarizeMetrics(readMetrics(file))));
}
