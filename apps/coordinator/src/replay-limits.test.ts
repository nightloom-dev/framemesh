import { appendFileSync, existsSync, mkdirSync, symlinkSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { appendFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fixtures } from '@framemesh/protocol/fixtures';
import type { JobEvent } from '@framemesh/protocol';
import { createReplayRecorder, DAMAGED_FILE } from './replay.ts';
import type { ReplayFs } from './replay.ts';

// Real files in a temporary directory: the damaged-record marker, the size limit of a record and the pruning of old records.
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'replay-limits-'));
  dirs.push(d);
  return d;
};
const spec = (job_id: string) => ({ job_id, scene: 'neon-fiber-crystal', frames: 1, price: 1 }) as const;
const ev = (type: keyof typeof fixtures.events) => ({ ...fixtures.events[type], k: 0 }) as JobEvent;
/** a manifest of this recorder's kind, padded to `bytes` */
const manifestOf = (name: string, bytes = 0) => {
  const m = JSON.stringify({ version: 1, job_id: name, pad: '' });
  return JSON.stringify({ version: 1, job_id: name, pad: 'x'.repeat(Math.max(0, bytes - m.length)) });
};
const size = (path: string): number => (statSync(path).isDirectory() ? readdirSync(path).reduce((n, f) => n + size(join(path, f)), 0) : statSync(path).size);

describe('a cut line that cannot be removed', () => {
  it('marks the record damaged beside it, logs one line and appends nothing after the cut line', async () => {
    const dir = tmp();
    let appends = 0;
    const fs: ReplayFs = {
      mkdir: async (p, recursive) => void mkdirSync(p, { recursive }),
      append: async (p, d) => {
        if (p.endsWith('events.jsonl') && ++appends === 2) {
          appendFileSync(p, d.slice(0, 9)); // half a line reaches the disk
          throw Object.assign(new Error('x'), { code: 'ENOSPC' });
        }
        await appendFile(p, d);
      },
      truncate: async () => {
        throw Object.assign(new Error('x'), { code: 'EIO' });
      },
      write: (p, d) => writeFile(p, d),
      rename,
    };
    const logs: string[] = [];
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, fs, log: (m) => logs.push(m) });
    rec.start(spec('jobA'));
    for (const t of ['job_state', 'frame_assigned', 'frame_encrypted', 'frame_paid'] as const) rec.event('jobA', ev(t));
    await rec.close();
    const events = readFileSync(join(dir, 'jobA', 'events.jsonl'), 'utf8');
    expect(events.endsWith('\n')).toBe(false); // the cut line is still there
    expect(events.split('\n')).toHaveLength(2); // one whole line, then the partial one; nothing after it
    expect(JSON.parse(readFileSync(join(dir, 'jobA', DAMAGED_FILE), 'utf8'))).toMatchObject({ reason: 'ENOSPC', cut_line: true });
    expect(appends).toBe(2);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('cutting the partial line failed: EIO');
    expect(logs[0]).toContain(`marked ${DAMAGED_FILE}`);
  });
});

describe('the size limit of a record', () => {
  it('stops the record at REPLAY_JOB_MAX_BYTES with whole lines, a marker and one log line; the job is not touched', async () => {
    const dir = tmp();
    const logs: string[] = [];
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, log: (m) => logs.push(m), jobMaxBytes: 12_000 });
    rec.start(spec('jobA'));
    for (let i = 0; i < 300; i++) rec.event('jobA', ev('frame_assigned'));
    await rec.close();
    const text = readFileSync(join(dir, 'jobA', 'events.jsonl'), 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(text.split('\n').filter(Boolean).length).toBeGreaterThan(0);
    expect(text.split('\n').filter(Boolean).length).toBeLessThan(300);
    expect(size(join(dir, 'jobA')) - size(join(dir, 'jobA', DAMAGED_FILE))).toBeLessThanOrEqual(12_000);
    expect(JSON.parse(readFileSync(join(dir, 'jobA', DAMAGED_FILE), 'utf8')).reason).toContain('size limit');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('size limit');
  });

  it('a blob that does not fit is not written, and the record is marked', async () => {
    const dir = tmp();
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, jobMaxBytes: 12_000 });
    rec.start(spec('jobA'));
    rec.event('jobA', ev('frame_encrypted'));
    rec.event('jobA', ev('frame_paid'));
    const hash = fixtures.events.frame_encrypted.payment_hash;
    rec.paid('jobA', 0, hash, new Uint8Array(20_000), Promise.reject(new Error('no refs')));
    await rec.close();
    expect(existsSync(join(dir, 'jobA', 'blobs', `${hash}.bin`))).toBe(false);
    expect(existsSync(join(dir, 'jobA', DAMAGED_FILE))).toBe(true);
  });
});

describe('pruning of old records', () => {
  const HOUR = 3600;
  it('removes the oldest records first, never a protected one, and leaves room for one more full record', async () => {
    const dir = tmp();
    const real = Date.now() / 1000;
    const record = (name: string, ageSeconds: number, extra: (p: string) => void = () => {}) => {
      const p = join(dir, name);
      mkdirSync(join(p, 'blobs'), { recursive: true });
      writeFileSync(join(p, 'manifest.json'), manifestOf(name));
      writeFileSync(join(p, 'blobs', 'x.bin'), Buffer.alloc(1000));
      extra(p);
      const t = real - ageSeconds;
      for (const f of [join(p, 'blobs', 'x.bin'), join(p, 'blobs'), join(p, 'manifest.json'), p]) utimesSync(f, t, t);
    };
    const logs: string[] = [];
    // the clock of the recorder is one hour ahead of the files' own time
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, log: (m) => logs.push(m), clock: { now: () => Date.now() + HOUR * 1000 }, totalMaxBytes: 12_000, jobMaxBytes: 10_000 });
    rec.start(spec('active'));
    await rec.close(); // writes the manifest of `active`; the recorder keeps no job after close, so start again below
    const rec2 = createReplayRecorder({ dir, network: fixtures.networkInfo, log: (m) => logs.push(m), clock: { now: () => Date.now() + HOUR * 1000 }, totalMaxBytes: 12_000, jobMaxBytes: 10_000 });
    record('old1', 5 * HOUR);
    record('old2', 4 * HOUR);
    record('kept', 6 * HOUR, (p) => writeFileSync(join(p, '.keep'), ''));
    record('recent', -HOUR + 100); // modified 100 s before the recorder's clock: protected by recency
    mkdirSync(join(dir, 'stray'));
    writeFileSync(join(dir, 'stray', 'f.bin'), Buffer.alloc(1000)); // not a record: no manifest
    rec2.start(spec('active')); // a job of this process: protected (its directory exists already, so it is switched off, never removed)
    rec2.start(spec('fresh'));
    await rec2.close();
    expect(readdirSync(dir).sort()).toEqual(['active', 'fresh', 'kept', 'recent', 'stray']);
    expect(logs.filter((l) => l.includes('old1') || l.includes('old2'))).toHaveLength(2);
    expect(logs.some((l) => l.includes('only protected records'))).toBe(true);
  });

  it('a record being written by this process is not removed even when it is the oldest', async () => {
    const dir = tmp();
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, clock: { now: () => Date.now() + 10 * 3600_000 }, totalMaxBytes: 1, jobMaxBytes: 10_000 });
    rec.start(spec('jobA'));
    await rec.close(); // the manifest is written, pruning ran with `jobA` still held
    expect(existsSync(join(dir, 'jobA', 'manifest.json'))).toBe(true);
  });
});

describe('pruning order', () => {
  it('removes exactly the oldest record when that is enough', async () => {
    const dir = tmp();
    const probe = tmp();
    const pr = createReplayRecorder({ dir: probe, network: fixtures.networkInfo });
    pr.start(spec('fresh'));
    await pr.close();
    const manifestBytes = statSync(join(probe, 'fresh', 'manifest.json')).size;
    const old = (name: string, ageSeconds: number) => {
      const p = join(dir, name);
      mkdirSync(p);
      writeFileSync(join(p, 'manifest.json'), manifestOf(name, 1000));
      const t = Date.now() / 1000 - ageSeconds;
      utimesSync(join(p, 'manifest.json'), t, t);
    };
    old('older', 7200);
    old('old', 3600);
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, clock: { now: () => Date.now() + 3600_000 }, jobMaxBytes: 10_000, totalMaxBytes: 10_000 + 1000 + manifestBytes });
    rec.start(spec('fresh'));
    await rec.close();
    expect(readdirSync(dir).sort()).toEqual(['fresh', 'old']);
  });
});


describe('what pruning may remove', () => {
  const old = (dir: string, name: string, manifest: string) => {
    const p = join(dir, name);
    mkdirSync(p);
    writeFileSync(join(p, 'manifest.json'), manifest);
    writeFileSync(join(p, 'data.bin'), Buffer.alloc(500));
    const t = Date.now() / 1000 - 7200;
    utimesSync(join(p, 'manifest.json'), t, t);
    return p;
  };
  const run = async (dir: string, logs: string[] = []) => {
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, log: (m) => logs.push(m), clock: { now: () => Date.now() + 3600_000 }, jobMaxBytes: 10_000, totalMaxBytes: 10_000 });
    rec.start(spec('fresh')); // target 0: everything that may go, goes
    await rec.close();
  };

  it('removes only a folder with a regular manifest of this version that names the folder; everything else stays', async () => {
    const dir = tmp();
    const outside = tmp();
    const target = old(outside, 'victim', manifestOf('victim')); // a real record somewhere else, reachable only through a link
    old(dir, 'good', manifestOf('good'));
    old(dir, 'not.a.job', manifestOf('not.a.job')); // valid manifest, but the name is not a job id
    old(dir, 'garbage', 'this is not json');
    old(dir, 'nullman', 'null');
    old(dir, 'wrongid', manifestOf('someone-else'));
    old(dir, 'ver2', JSON.stringify({ version: 2, job_id: 'ver2' }));
    old(dir, 'big', manifestOf('big', 70_000));
    const dirman = old(dir, 'dirman', '');
    rmSync(join(dirman, 'manifest.json'));
    mkdirSync(join(dirman, 'manifest.json'));
    const linkman = old(dir, 'linkman', '');
    rmSync(join(linkman, 'manifest.json'));
    writeFileSync(join(outside, 'linked-manifest.json'), manifestOf('linkman')); // valid, and names the folder
    symlinkSync(join(outside, 'linked-manifest.json'), join(linkman, 'manifest.json'));
    symlinkSync(target, join(dir, 'linkdir'));
    await run(dir);
    expect(readdirSync(dir).sort()).toEqual(['big', 'dirman', 'fresh', 'garbage', 'linkdir', 'linkman', 'not.a.job', 'nullman', 'ver2', 'wrongid']);
    expect(readdirSync(target).sort()).toEqual(['data.bin', 'manifest.json']);
  });

  it('concurrent prunes remove and log one record once', async () => {
    const dir = tmp();
    old(dir, 'good', manifestOf('good'));
    const logs: string[] = [];
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, log: (m) => logs.push(m), clock: { now: () => Date.now() + 3600_000 }, jobMaxBytes: 10_000, totalMaxBytes: 10_000 });
    for (const n of ['a1', 'a2', 'a3', 'a4']) rec.start(spec(n));
    await rec.close();
    expect(logs.filter((l) => l.includes('record good'))).toHaveLength(1);
    expect(existsSync(join(dir, 'good'))).toBe(false);
  });
});
