// npm run metrics -- [run] — таблица метрик прогона (SPEC §10.3) для README и /guide: только замеренные цифры.
// Ищет metrics.jsonl в replays/<run>/, затем в apps/web/public/replay/<run>/; без аргумента — запись по умолчанию.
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

/** Markdown-таблица: её же вставляют в README. */
export function metricsTable(s: MetricsSummary): string {
  // coordinator пишет 0, когда замера нет (воркер его не прислал): показываем прочерк, а не ноль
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
    console.error(`metrics.jsonl для прогона «${run}» не найден ни в replays/, ни в apps/web/public/replay/`);
    process.exit(1);
  }
  console.log(metricsTable(summarizeMetrics(readMetrics(file))));
}
