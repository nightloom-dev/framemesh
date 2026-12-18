import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { dirSize, exportReplay } from './export-replay.ts';

const SYNTHETIC = join(import.meta.dirname, '../apps/web/public/replay/synthetic');
const tmp: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'fm-replay-'));
  tmp.push(d);
  return d;
};
afterEach(() => tmp.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

test('copies the whole recording and makes it the default', () => {
  const from = dir();
  const to = dir();
  cpSync(SYNTHETIC, join(from, 'run-1'), { recursive: true });
  const bytes = exportReplay('run-1', from, to);
  expect(bytes).toBe(dirSize(SYNTHETIC));
  expect(dirSize(join(to, 'run-1'))).toBe(bytes);
  expect(JSON.parse(readFileSync(join(to, 'index.json'), 'utf8'))).toEqual({ default: 'run-1' });
});

test('an unfinished result file (*.tmp) is not exported', () => {
  const from = dir();
  const to = dir();
  cpSync(SYNTHETIC, join(from, 'cut'), { recursive: true });
  writeFileSync(join(from, 'cut', 'output.zip.tmp'), 'half a zip');
  expect(exportReplay('cut', from, to)).toBe(dirSize(SYNTHETIC));
  expect(existsSync(join(to, 'cut', 'output.zip.tmp'))).toBe(false);
  expect(JSON.parse(readFileSync(join(to, 'index.json'), 'utf8'))).toEqual({ default: 'cut' });
});

test('index.json lists the result files of each recording, nothing for recordings without them', () => {
  const from = dir();
  const to = dir();
  cpSync(SYNTHETIC, join(from, 'with-out'), { recursive: true });
  writeFileSync(join(from, 'with-out', 'output.zip'), 'zip');
  exportReplay('with-out', from, to);
  cpSync(SYNTHETIC, join(from, 'plain'), { recursive: true });
  exportReplay('plain', from, to);
  // a recording exported earlier stays in the list
  expect(JSON.parse(readFileSync(join(to, 'index.json'), 'utf8'))).toEqual({ default: 'plain', outputs: { 'with-out': ['zip'] } });
  writeFileSync(join(from, 'plain', 'output.mp4'), 'mp4');
  exportReplay('plain', from, to);
  expect(JSON.parse(readFileSync(join(to, 'index.json'), 'utf8')).outputs).toEqual({ 'with-out': ['zip'], plain: ['mp4'] });
});

test('an incomplete recording, a foreign name or excess size is an error, not a silent copy', () => {
  const from = dir();
  const to = dir();
  cpSync(SYNTHETIC, join(from, 'run-1'), { recursive: true });
  rmSync(join(from, 'run-1', 'events.jsonl'));
  expect(() => exportReplay('run-1', from, to)).toThrow(/events\.jsonl/);
  expect(() => exportReplay('../etc', from, to)).toThrow(/bad run name/);
  cpSync(SYNTHETIC, join(from, 'big'), { recursive: true });
  writeFileSync(join(from, 'big', 'blobs', 'pad.bin'), new Uint8Array(31 * 1024 * 1024));
  expect(() => exportReplay('big', from, to)).toThrow(/30 MB/);
});
