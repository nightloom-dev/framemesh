import { join } from 'node:path';
import { expect, test } from 'vitest';
import { summarizeMetrics } from '@framemesh/protocol';
import { metricsTable, readMetrics } from './metrics.ts';

const SYNTHETIC = join(import.meta.dirname, '../apps/web/public/replay/synthetic/metrics.jsonl');

test('таблица метрик синтетической записи: строки по каждому этапу и итог', () => {
  const rows = readMetrics(SYNTHETIC);
  const s = summarizeMetrics(rows);
  const table = metricsTable(s);
  expect(table.split('\n').filter((l) => /^\| (Render|Encrypt|Payment|Verify)/.test(l))).toHaveLength(4);
  expect(table).toContain(`Frames: ${rows.length}, verified: ${rows.filter((r) => r.verdict === 'PASS').length}`);
  expect(table).toContain(`| Render, ms | ${Math.round(s.render_ms.p50)} | ${Math.round(s.render_ms.p95)} |`);
});

test('этап без замера (нули) печатается прочерком', () => {
  const rows = readMetrics(SYNTHETIC).map((r) => ({ ...r, render_ms: 0 }));
  expect(metricsTable(summarizeMetrics(rows))).toContain('| Render, ms | — | — |');
});
