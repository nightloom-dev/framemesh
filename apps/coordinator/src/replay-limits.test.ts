import { appendFileSync, existsSync, mkdirSync, symlinkSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { appendFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  it('events stop at the cap plus its eighth, with whole lines, a marker and one log line; the job is not touched', async () => {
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
    expect(size(join(dir, 'jobA')) - size(join(dir, 'jobA', DAMAGED_FILE))).toBeLessThanOrEqual(12_000 + 1500);
    expect(size(join(dir, 'jobA')) - size(join(dir, 'jobA', DAMAGED_FILE))).toBeGreaterThan(12_000); // it went past the cap into the margin
    expect(JSON.parse(readFileSync(join(dir, 'jobA', DAMAGED_FILE), 'utf8')).reason).toContain('size limit');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('size limit');
  });

  it('at the cap images stop but events and metrics go on to the last event; one marker, one log line', async () => {
    const dir = tmp();
    const logs: string[] = [];
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, log: (m) => logs.push(m), jobMaxBytes: 12_000 });
    rec.start(spec('jobA'));
    const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;
    const ok = hash(1);
    const big = hash(2);
    const after = hash(3);
    const frame = (k: number, h: `0x${string}`, blob: number) => {
      rec.event('jobA', { ...fixtures.events.frame_encrypted, k, payment_hash: h } as JobEvent);
      rec.event('jobA', { ...fixtures.events.frame_paid, k } as JobEvent);
      rec.paid('jobA', k, h, new Uint8Array(blob), Promise.resolve({ k, x: 0, y: 0, ref_png: 'AA==', tile_png: 'AA==' }));
      rec.event('jobA', { ...fixtures.events.frame_verified, k } as JobEvent);
    };
    frame(0, ok, 5000);
    await new Promise((r) => setTimeout(r, 30)); // its references reach the disk before the next frame starts
    for (let i = 0; i < 30; i++) rec.event('jobA', ev('frame_assigned')); // the events alone take the record past the cap
    frame(1, big, 20_000); // does not fit: the cut
    frame(2, after, 10); // would fit, but images stay off after the cut
    rec.event('jobA', { type: 'job_state', ts: 9, status: 'done' });
    await rec.close();
    const names = readdirSync(join(dir, 'jobA', 'blobs'));
    expect(names).toEqual([`${ok}.bin`]);
    expect(readdirSync(join(dir, 'jobA', 'refs')).sort()).toEqual([`${ok}.json`]);
    const last = readFileSync(join(dir, 'jobA', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    expect(last.at(-1)).toMatchObject({ type: 'job_state', status: 'done' });
    expect(last).toHaveLength(40);
    const total = size(join(dir, 'jobA')) - size(join(dir, 'jobA', DAMAGED_FILE));
    expect(total).toBeGreaterThan(12_000); // events went on past the cap, into the margin
    expect(total).toBeLessThanOrEqual(13_500);
    expect(readFileSync(join(dir, 'jobA', 'metrics.jsonl'), 'utf8').split('\n').filter(Boolean)).toHaveLength(3);
    expect(JSON.parse(readFileSync(join(dir, 'jobA', DAMAGED_FILE), 'utf8'))).toMatchObject({ images_cut: true });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('no image');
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

  it('a later events stop keeps images_cut in the marker and names the real limit', async () => {
    const dir = tmp();
    const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, jobMaxBytes: 12_000 });
    rec.start(spec('jobA'));
    rec.event('jobA', ev('frame_encrypted'));
    rec.event('jobA', ev('frame_paid'));
    rec.paid('jobA', 0, fixtures.events.frame_encrypted.payment_hash, new Uint8Array(20_000), Promise.reject(new Error('x')));
    for (let i = 0; i < 300; i++) rec.event('jobA', ev('frame_assigned'));
    await rec.close();
    const m = JSON.parse(readFileSync(join(dir, 'jobA', DAMAGED_FILE), 'utf8'));
    expect(m).toMatchObject({ images_cut: true, reason: 'size limit of 13500 bytes reached' });
    expect(existsSync(join(dir, 'jobA', `${DAMAGED_FILE}.tmp`))).toBe(false);
  });

  describe('a frame keeps its blob and references together', () => {
    // After the blob is on disk close() has nothing left to do but wait for the references: within some turns of the
    // event loop (no timer) `p` has settled unless it is waiting for them.
    const turn = () => new Promise<void>((r) => setImmediate(r));
    const stillWaiting = async (p: Promise<unknown>, blobFile: string) => {
      let done = false;
      void p.then(() => (done = true));
      while (!existsSync(blobFile)) await turn();
      for (let i = 0; i < 200 && !done; i++) await turn(); // a close() that does not wait settles within a few turns of file I/O
      return !done;
    };
    const refsOf = (pad: number) => ({ k: 0, x: 0, y: 0, ref_png: 'A'.repeat(pad), tile_png: 'AA==' });
    const hashA = fixtures.events.frame_encrypted.payment_hash;
    const run = async (blob: number | undefined, refsPad: number) => {
      const dir = tmp();
      const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, jobMaxBytes: 20_000 });
      rec.start(spec('jobA'));
      rec.event('jobA', ev('frame_encrypted'));
      rec.event('jobA', ev('frame_paid'));
      rec.paid('jobA', 0, hashA, blob === undefined ? undefined : new Uint8Array(blob), Promise.resolve(refsOf(refsPad)));
      await rec.close();
      const has = (sub: string, ext: string) => existsSync(join(dir, 'jobA', sub, `${hashA}.${ext}`));
      return { blob: has('blobs', 'bin'), refs: has('refs', 'json'), marked: existsSync(join(dir, 'jobA', DAMAGED_FILE)) };
    };
    it('a blob that fits brings its references even when they cross the cap (into the margin)', async () => {
      expect(await run(15_000, 4000)).toEqual({ blob: true, refs: true, marked: false });
    });
    it('references beyond the margin are skipped and the record is marked', async () => {
      expect(await run(15_000, 9000)).toEqual({ blob: true, refs: false, marked: true });
    });
    it('close() waits for references that arrive after it was called, and for their marker', async () => {
      const dir = tmp();
      const rec = createReplayRecorder({ dir, network: fixtures.networkInfo, jobMaxBytes: 20_000 });
      rec.start(spec('jobA'));
      rec.event('jobA', ev('frame_encrypted'));
      rec.event('jobA', ev('frame_paid'));
      let deliver!: () => void;
      const late = new Promise<ReturnType<typeof refsOf>>((r) => (deliver = () => r(refsOf(9000))));
      rec.paid('jobA', 0, hashA, new Uint8Array(15_000), late);
      const closing = rec.close(); // the references are still on their way here
      expect(await stillWaiting(closing, join(dir, 'jobA', 'blobs', `${hashA}.bin`))).toBe(true);
      deliver(); // by hand, after close() was called and is waiting for it
      await closing;
      expect(existsSync(join(dir, 'jobA', 'refs', `${hashA}.json`))).toBe(false);
      expect(existsSync(join(dir, 'jobA', DAMAGED_FILE))).toBe(true); // the skip is already marked, not still being written
      const dir2 = tmp();
      const rec2 = createReplayRecorder({ dir: dir2, network: fixtures.networkInfo, jobMaxBytes: 20_000 });
      rec2.start(spec('jobA'));
      rec2.event('jobA', ev('frame_encrypted'));
      rec2.event('jobA', ev('frame_paid'));
      let deliver2!: () => void;
      rec2.paid('jobA', 0, hashA, new Uint8Array(15_000), new Promise((r) => (deliver2 = () => r(refsOf(4000)))));
      const closing2 = rec2.close();
      expect(await stillWaiting(closing2, join(dir2, 'jobA', 'blobs', `${hashA}.bin`))).toBe(true);
      deliver2();
      await closing2;
      expect(existsSync(join(dir2, 'jobA', 'refs', `${hashA}.json`))).toBe(true);
    });
    it('a blob that does not fit leaves no references either', async () => {
      expect(await run(30_000, 100)).toEqual({ blob: false, refs: false, marked: true });
    });
    it('references without a blob stop at the cap', async () => {
      expect(await run(undefined, 100)).toEqual({ blob: false, refs: true, marked: false });
      expect(await run(undefined, 18_500)).toEqual({ blob: false, refs: false, marked: true });
    });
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

describe('pruning: sequence and links', () => {
  const rec = (dir: string) => createReplayRecorder({ dir, network: fixtures.networkInfo, log: (m) => logs.push(m), clock: { now: () => Date.now() + 3600_000 }, jobMaxBytes: 10_000, totalMaxBytes: 10_000 });
  let logs: string[] = [];
  const old = (dir: string, name: string) => {
    const p = join(dir, name);
    mkdirSync(p);
    writeFileSync(join(p, 'manifest.json'), manifestOf(name));
    writeFileSync(join(p, 'data.bin'), Buffer.alloc(500));
    const t = Date.now() / 1000 - 7200;
    utimesSync(join(p, 'manifest.json'), t, t);
    return p;
  };

  it('two starts one after the other both prune', async () => {
    logs = [];
    const dir = tmp();
    old(dir, 'first');
    const r = rec(dir);
    r.start(spec('a1'));
    await r.close();
    expect(existsSync(join(dir, 'first'))).toBe(false);
    old(dir, 'second');
    const r2 = rec(dir);
    r2.start(spec('a2'));
    r2.start(spec('a3'));
    await r2.close();
    expect(existsSync(join(dir, 'second'))).toBe(false);
    // the same recorder, a second start after the first prune has finished
    old(dir, 'third');
    const r3 = rec(dir);
    r3.start(spec('b1'));
    await vi.waitFor(() => expect(existsSync(join(dir, 'third'))).toBe(false));
    old(dir, 'fourth');
    r3.start(spec('b2'));
    await vi.waitFor(() => expect(existsSync(join(dir, 'fourth'))).toBe(false));
    await r3.close();
  });

  it('a symlink to a folder whose manifest names the link itself is not removed, nor is its target', async () => {
    logs = [];
    const dir = tmp();
    const outside = tmp();
    old(outside, 'linkname'); // a real record under another name, whose manifest says `linkname`
    symlinkSync(join(outside, 'linkname'), join(dir, 'linkname'));
    const r = rec(dir);
    r.start(spec('fresh'));
    await r.close();
    expect(readdirSync(dir).sort()).toEqual(['fresh', 'linkname']);
    expect(readdirSync(join(outside, 'linkname')).sort()).toEqual(['data.bin', 'manifest.json']);
  });

  it('a record with links inside is removed without following them', async () => {
    logs = [];
    const dir = tmp();
    const outside = tmp();
    writeFileSync(join(outside, 'precious.txt'), Buffer.alloc(5000));
    mkdirSync(join(outside, 'subdir'));
    writeFileSync(join(outside, 'subdir', 'inner.txt'), 'keep');
    const p = old(dir, 'good');
    symlinkSync(join(outside, 'precious.txt'), join(p, 'file-link'));
    symlinkSync(join(outside, 'subdir'), join(p, 'dir-link'));
    const r = rec(dir);
    r.start(spec('fresh'));
    await r.close();
    expect(existsSync(join(dir, 'good'))).toBe(false);
    expect(Number(/\((\d+) bytes\)/.exec(logs.join('\n'))?.[1])).toBeLessThan(2000); // the 5000 bytes behind the link are not counted
    expect(readdirSync(outside).sort()).toEqual(['precious.txt', 'subdir']);
    expect(readdirSync(join(outside, 'subdir'))).toEqual(['inner.txt']);
  });
});

