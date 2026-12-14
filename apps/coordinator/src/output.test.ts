import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobStatus } from '@framemesh/protocol';
import { createOutput, frameName, trimPng } from './output.ts';
import type { OutputOptions } from './output.ts';
import type { Payments } from './core.ts';

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** n bytes (n >= 32) shaped like a PNG: signature, one filler chunk, IEND; different for every k */
const png = (k: number, n = 50) => {
  const out = new Uint8Array(n);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  new DataView(out.buffer).setUint32(8, n - 32);
  out.set([0x74, 0x45, 0x58, 0x74], 12);
  for (let i = 16; i < n - 16; i++) out[i] = (i * 7 + k * 13) & 255;
  out.set([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82], n - 12);
  return out;
};
/** each setup() gets its own temp root: leftovers are looked for only there, never in the shared temp directory */
let tmpRoot = '';
const tmpEntries = () => readdirSync(tmpRoot);

const jobs = new Map<string, { status: JobStatus; frames: number }>();
afterEach(() => jobs.clear());

function setup(status: JobStatus = 'done', frames = 3, o: Partial<OutputOptions> = {}) {
  jobs.set('jobA', { status, frames });
  tmpRoot = mkdtempSync(join(tmpdir(), 'output-root-'));
  dirs.push(tmpRoot);
  const out = createOutput({ job: (id) => jobs.get(id), tmpDir: tmpRoot, ...o });
  const server = createServer((req, res) => {
    const m = /^\/(\w+)\.(zip|mp4)$/.exec(req.url ?? '') as RegExpExecArray;
    void out.serve(m[1]!, m[2] as 'zip' | 'mp4', req, res);
  });
  servers.push(server);
  return new Promise<{ out: typeof out; url: string }>((r) => server.listen(0, '127.0.0.1', () => r({ out, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` })));
}
const fill = (out: ReturnType<typeof createOutput>, ks: number[], size = 50, job = 'jobA', make: (k: number, size: number) => Uint8Array = png) => {
  const inner: Payments = {
    check: async () => ({ ok: false }),
    pay: async () => ({ ok: false, reason: 'x' }),
    verify: async (a) => ({ verdict: 'PASS', ssim: 1, tile_score: 1, laplace_ratio: 1, verify_ms: 1, png: make(a.k, size) }),
  };
  return Promise.all(ks.map((k) => out.wrap(inner).verify({ job_id: job, k } as never, '0x00' as never)));
};
/** a real small PNG (the stored bytes are trimmed at IEND, so test frames must have one) */
function mkPng(w: number, h: number, shade: number) {
  const raw = Buffer.alloc((w * 3 + 1) * h, shade);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  const c = (t: string, d: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), c('IHDR', ihdr), c('IDAT', deflateSync(raw)), c('IEND', Buffer.alloc(0))]));
}

/** an independent reader: walks the central directory, then checks each local header and the CRC */
function readZip(buf: Buffer) {
  const eocd = buf.length - 22;
  expect(buf.readUInt32LE(eocd)).toBe(0x06054b50);
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  expect(p + buf.readUInt32LE(eocd + 12)).toBe(eocd);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < n; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    expect(buf.readUInt16LE(p + 10)).toBe(0); // stored
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString('ascii');
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    expect(crc32(data)).toBe(crc);
    files.set(name, Buffer.from(data));
    p += 46 + nl;
  }
  return files;
}

describe('output.zip', () => {
  it('holds every verified frame byte for byte, under fixed names, and is readable by an independent parser', async () => {
    const { out, url } = await setup();
    await fill(out, [2, 0, 1]);
    const r = await fetch(`${url}/jobA.zip`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/zip');
    const buf = Buffer.from(await r.arrayBuffer());
    expect(Number(r.headers.get('content-length'))).toBe(buf.length);
    const files = readZip(buf);
    expect([...files.keys()]).toEqual(['frame_0001.png', 'frame_0002.png', 'frame_0003.png']);
    for (let k = 0; k < 3; k++) expect(files.get(frameName(k))!.equals(Buffer.from(png(k)))).toBe(true);
  });

  it('bytes() is exactly what the route serves; no frames, no bytes', async () => {
    const { out, url } = await setup();
    expect(await out.bytes('jobA', 'zip')).toBeUndefined();
    await fill(out, [1, 0]);
    const served = Buffer.from(await (await fetch(`${url}/jobA.zip`)).arrayBuffer());
    expect(Buffer.from((await out.bytes('jobA', 'zip'))!).equals(served)).toBe(true);
    expect(await out.bytes('jobA', 'mp4')).toBeUndefined(); // no ffmpeg
    expect(await out.bytes('nope', 'zip')).toBeUndefined();
  });

  it('a job that is queued, running or paused gets no archive (409); an ended job gets the verified frames, a job without any 404', async () => {
    for (const status of ['running', 'paused', 'queued'] as const) {
      const { out, url } = await setup(status, 1);
      await fill(out, [0]);
      expect((await fetch(`${url}/jobA.zip`)).status).toBe(409);
      expect((await fetch(`${url}/jobA.mp4`)).status).toBe(409);
    }
    for (const status of ['cancelled', 'failed'] as const) {
      const { out, url } = await setup(status, 3);
      expect((await fetch(`${url}/jobA.zip`)).status).toBe(404); // nothing verified
      await fill(out, [0, 2]);
      const files = readZip(Buffer.from(await (await fetch(`${url}/jobA.zip`)).arrayBuffer()));
      expect([...files.keys()]).toEqual(['frame_0001.png', 'frame_0003.png']);
    }
    const { out, url } = await setup('done', 1);
    const fail: Payments = { check: async () => ({ ok: false }), pay: async () => ({ ok: false, reason: 'x' }), verify: async () => ({ verdict: 'SSIM_FAIL', ssim: 0, tile_score: null, laplace_ratio: null, verify_ms: 1, png: png(0) }) };
    await out.wrap(fail).verify({ job_id: 'jobA', k: 0 } as never, '0x00' as never);
    expect((await fetch(`${url}/jobA.zip`)).status).toBe(404);
    expect((await fetch(`${url}/nope.zip`)).status).toBe(404);
  });

  it('bytes after the IEND chunk never reach the archive or the mp4 input', async () => {
    const honest = mkPng(8, 8, 90);
    const extra = mkPng(8, 8, 200);
    expect(Buffer.from(trimPng(Buffer.concat([honest, extra]))!).equals(Buffer.from(honest))).toBe(true);
    expect(trimPng(honest.subarray(0, honest.length - 1))).toBeUndefined();
    const { out, url } = await setup('done', 1);
    await fill(out, [0], 0, 'jobA', () => new Uint8Array(Buffer.concat([honest, extra])));
    const files = readZip(Buffer.from(await (await fetch(`${url}/jobA.zip`)).arrayBuffer()));
    expect(files.get('frame_0001.png')!.equals(Buffer.from(honest))).toBe(true);
  });

  it('the total cap: a frame that does not fit evicts finished jobs, oldest first, never a running job; a frame that still does not fit leaves its job without an archive (413)', async () => {
    const { out, url } = await setup('done', 2, { maxBytes: 120 });
    jobs.set('run', { status: 'running', frames: 2 });
    await fill(out, [0, 1], 50, 'jobA'); // 100 bytes, finished
    await fill(out, [0], 50, 'run'); // 150 > 120: jobA is evicted
    expect((await fetch(`${url}/jobA.zip`)).status).toBe(404);
    // a running job is never taken from: the next frame of `run` fits (100), a third job's frame does not
    await fill(out, [1], 50, 'run');
    jobs.set('late', { status: 'running', frames: 1 });
    await fill(out, [0], 50, 'late'); // 150 > 120, only running jobs left
    jobs.get('run')!.status = 'done';
    jobs.get('late')!.status = 'done';
    const ask = async (id: string) => {
      const m = createServer((req, res) => void out.serve(id, 'zip', req, res));
      servers.push(m);
      await new Promise<void>((r) => m.listen(0, '127.0.0.1', r));
      return fetch(`http://127.0.0.1:${(m.address() as { port: number }).port}/`);
    };
    expect((await ask('run')).status).toBe(200);
    expect((await ask('late')).status).toBe(413);
  });

  it('a zip of many large frames raises no listener warning', async () => {
    const warnings: string[] = [];
    const onWarn = (w: Error) => void warnings.push(w.name);
    process.on('warning', onWarn);
    const { out, url } = await setup('done', 30);
    await fill(out, Array.from({ length: 30 }, (_, k) => k), 400_000);
    const buf = Buffer.from(await (await fetch(`${url}/jobA.zip`)).arrayBuffer());
    await new Promise((r) => setImmediate(r));
    process.off('warning', onWarn);
    expect(readZip(buf).size).toBe(30);
    expect(warnings).not.toContain('MaxListenersExceededWarning');
  });

  it('forget frees the frames', async () => {
    const { out, url } = await setup('done', 1);
    await fill(out, [0]);
    out.forget('jobA');
    expect((await fetch(`${url}/jobA.zip`)).status).toBe(404);
  });
});

function fakeBin(script: string) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
  dirs.push(dir);
  const bin = join(dir, 'ffmpeg');
  writeFileSync(bin, `#!/bin/sh\n${script}\n`);
  chmodSync(bin, 0o755);
  return bin;
}
// last argument is the output file
const WRITE_OUT = 'for a; do last="$a"; done; cat > /dev/null; printf "FAKEMP4" > "$last"';

describe('output.mp4', () => {
  it('503 without a binary or with a file that is not executable; the zip still works', async () => {
    const { out, url } = await setup('done', 1);
    await fill(out, [0]);
    expect((await fetch(`${url}/jobA.mp4`)).status).toBe(503);
    const dir = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'x'), 'not executable');
    const b = await setup('done', 1, { ffmpegBin: join(dir, 'x') });
    await fill(b.out, [0]);
    expect((await fetch(`${b.url}/jobA.mp4`)).status).toBe(503);
    expect((await fetch(`${b.url}/jobA.zip`)).status).toBe(200);
  });

  it('runs the binary without a shell, feeds it the frames in order, serves its output, caches it and leaves nothing in the temp dir', async () => {
    const log = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    dirs.push(log);
    const bin = fakeBin(`echo "$@" > ${log}/args; for a; do last="$a"; done; cat > ${log}/in; printf FAKEMP4 > "$last"; echo run >> ${log}/runs`);
    const { out, url } = await setup('done', 2, { ffmpegBin: bin });
    await fill(out, [1, 0]);
    const r = await fetch(`${url}/jobA.mp4`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('video/mp4');
    expect(await r.text()).toBe('FAKEMP4');
    expect(readFileSync(`${log}/in`).equals(Buffer.concat([Buffer.from(png(0)), Buffer.from(png(1))]))).toBe(true);
    expect(readFileSync(`${log}/args`, 'utf8')).toContain('-nostdin');
    expect(tmpEntries()).toEqual([]);
    expect(await (await fetch(`${url}/jobA.mp4`)).text()).toBe('FAKEMP4');
    expect(readFileSync(`${log}/runs`, 'utf8')).toBe('run\n'); // second answer from the cache
  });

  it('a failing binary is 502 and leaves nothing behind', async () => {
    const { out, url } = await setup('done', 1, { ffmpegBin: fakeBin('cat > /dev/null; echo boom >&2; exit 3') });
    await fill(out, [0]);
    expect((await fetch(`${url}/jobA.mp4`)).status).toBe(502);
    expect(tmpEntries()).toEqual([]);
  });

  it('the time limit kills a child that does not finish (fake timers)', async () => {
    const marker = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    dirs.push(marker);
    const { out, url } = await setup('done', 1, { ffmpegBin: fakeBin(`touch ${marker}/started; cat > /dev/null; exec sleep 30`), ffmpegTimeoutMs: 5000 });
    await fill(out, [0]);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = fetch(`${url}/jobA.mp4`);
    // the child has started, so the limit timer exists: only now the clock moves
    for (const end = Date.now() + 10_000; Date.now() < end && !existsSync(`${marker}/started`); ) await new Promise((r) => setImmediate(r));
    expect(existsSync(`${marker}/started`)).toBe(true);
    await vi.advanceTimersByTimeAsync(5001);
    expect((await p).status).toBe(504);
    expect(tmpEntries()).toEqual([]);
  });

  it('the size limit: a result over the cap is refused (413)', async () => {
    const { out, url } = await setup('done', 1, { ffmpegBin: fakeBin(WRITE_OUT), mp4MaxBytes: 3 });
    await fill(out, [0]);
    expect((await fetch(`${url}/jobA.mp4`)).status).toBe(413);
  });

  it('a client that leaves does not stop the assembly: it finishes, is cached, and the next request gets it without a second run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    dirs.push(dir);
    const bin = fakeBin(`echo run >> ${dir}/runs; for a; do last="$a"; done; cat > /dev/null; sleep 0.3; printf FAKEMP4 > "$last"`);
    const { out, url } = await setup('done', 1, { ffmpegBin: bin });
    await fill(out, [0]);
    const ac = new AbortController();
    const gone = fetch(`${url}/jobA.mp4`, { signal: ac.signal }).catch(() => 'aborted');
    await vi.waitFor(() => expect(existsSync(`${dir}/runs`)).toBe(true), { timeout: 5000 });
    ac.abort();
    expect(await gone).toBe('aborted');
    await new Promise((r) => setTimeout(r, 600));
    const r = await fetch(`${url}/jobA.mp4`);
    expect(await r.text()).toBe('FAKEMP4');
    expect(readFileSync(`${dir}/runs`, 'utf8')).toBe('run\n');
  });

  it('two requests at once share one run', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    dirs.push(dir);
    const bin = fakeBin(`echo run >> ${dir}/runs; for a; do last="$a"; done; cat > /dev/null; sleep 0.3; printf FAKEMP4 > "$last"`);
    const { out, url } = await setup('done', 1, { ffmpegBin: bin });
    await fill(out, [0]);
    const rs = await Promise.all([fetch(`${url}/jobA.mp4`), fetch(`${url}/jobA.mp4`)]);
    expect(await Promise.all(rs.map((r) => r.text()))).toEqual(['FAKEMP4', 'FAKEMP4']);
    expect(readFileSync(`${dir}/runs`, 'utf8')).toBe('run\n');
  });

  it('assemblies of different jobs run one at a time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    dirs.push(dir);
    const bin = fakeBin(`echo start >> ${dir}/log; for a; do last="$a"; done; cat > /dev/null; sleep 0.3; printf FAKEMP4 > "$last"; echo end >> ${dir}/log`);
    const { out, url } = await setup('done', 1, { ffmpegBin: bin });
    jobs.set('jobB', { status: 'done', frames: 1 });
    await fill(out, [0]);
    await fill(out, [0], 50, 'jobB');
    const ask = (id: string) => {
      const m = createServer((req, res) => void out.serve(id, 'mp4', req, res));
      servers.push(m);
      return new Promise<Response>((r) => m.listen(0, '127.0.0.1', () => r(fetch(`http://127.0.0.1:${(m.address() as { port: number }).port}/`))));
    };
    void url;
    const rs = await Promise.all([ask('jobA'), ask('jobB')]);
    expect(rs.map((r) => r.status)).toEqual([200, 200]);
    expect(readFileSync(`${dir}/log`, 'utf8').split('\n').filter(Boolean)).toEqual(['start', 'end', 'start', 'end']);
  });

  it('the cached mp4 counts against the cap and goes with its job when that is evicted', async () => {
    const { out, url } = await setup('done', 1, { ffmpegBin: fakeBin(WRITE_OUT), maxBytes: 100 });
    await fill(out, [0], 50);
    expect((await fetch(`${url}/jobA.mp4`)).status).toBe(200); // 50 + 7 cached
    jobs.set('next', { status: 'running', frames: 1 });
    await fill(out, [0], 50, 'next'); // 107 > 100 only if the mp4 is counted
    expect((await fetch(`${url}/jobA.zip`)).status).toBe(404);
    expect((await fetch(`${url}/jobA.mp4`)).status).toBe(404);
  });

  it('frames appended after IEND are not fed to ffmpeg', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    dirs.push(dir);
    const { out, url } = await setup('done', 1, { ffmpegBin: fakeBin(`for a; do last="$a"; done; cat > ${dir}/in; printf FAKEMP4 > "$last"`) });
    const honest = mkPng(8, 8, 90);
    await fill(out, [0], 0, 'jobA', () => new Uint8Array(Buffer.concat([honest, mkPng(8, 8, 200)])));
    expect((await fetch(`${url}/jobA.mp4`)).status).toBe(200);
    expect(readFileSync(`${dir}/in`).equals(Buffer.from(honest))).toBe(true);
  });
});

describe('output.mp4 and changing frames, memory and readers', () => {
  const fresh = () => {
    const dir = mkdtempSync(join(tmpdir(), 'fake-ffmpeg-'));
    dirs.push(dir);
    return dir;
  };
  /** the "mp4" is the number of input bytes: it shows how many frames the run was fed */
  const counting = (dir: string, nap = '') => fakeBin(`echo run >> ${dir}/runs; for a; do last="$a"; done; cat > ${dir}/in; ${nap} wc -c < ${dir}/in > "$last"; touch ${dir}/started`);
  const runs = (dir: string) => readFileSync(`${dir}/runs`, 'utf8').split('\n').filter(Boolean).length;

  it('a frame stored after the mp4 was cached drops the cache: the next mp4 has all frames', async () => {
    const dir = fresh();
    const { out, url } = await setup('cancelled', 2, { ffmpegBin: counting(dir) });
    await fill(out, [0], 40);
    expect(Number((await (await fetch(`${url}/jobA.mp4`)).text()).trim())).toBe(40);
    await fill(out, [1], 40); // a PASS that arrives after cancel
    expect(Number((await (await fetch(`${url}/jobA.mp4`)).text()).trim())).toBe(80);
    expect(Number((await (await fetch(`${url}/jobA.mp4`)).text()).trim())).toBe(80);
    expect(runs(dir)).toBe(2);
  });

  it('an assembly that was running when a frame arrived is not cached as current', async () => {
    const dir = fresh();
    const { out, url } = await setup('cancelled', 2, { ffmpegBin: counting(dir, 'sleep 0.3;') });
    await fill(out, [0], 40);
    const first = fetch(`${url}/jobA.mp4`);
    for (const end = Date.now() + 5000; Date.now() < end && !existsSync(`${dir}/runs`); ) await new Promise((r) => setTimeout(r, 10));
    await fill(out, [1], 40);
    const second = fetch(`${url}/jobA.mp4`); // does not join the run made for one frame
    expect(Number((await (await first).text()).trim())).toBe(40); // built from one frame, answered to its own request
    expect(Number((await (await second).text()).trim())).toBe(80);
    expect(Number((await (await fetch(`${url}/jobA.mp4`)).text()).trim())).toBe(80);
    expect(runs(dir)).toBe(2);
  });

  it('an mp4 that cannot fit the cap is refused with 413 and ffmpeg is not run again', async () => {
    const dir = fresh();
    const { out, url } = await setup('done', 1, { ffmpegBin: counting(dir), maxBytes: 51 });
    await fill(out, [0], 50);
    for (let i = 0; i < 5; i++) expect((await fetch(`${url}/jobA.mp4`)).status).toBe(413);
    expect(runs(dir)).toBe(1);
    expect((await fetch(`${url}/jobA.zip`)).status).toBe(200);
  });

  it('forget during an assembly answers the waiting request 404', async () => {
    const dir = fresh();
    const { out, url } = await setup('done', 1, { ffmpegBin: fakeBin(`touch ${dir}/started; cat > /dev/null; exec sleep 30`) });
    await fill(out, [0]);
    const p = fetch(`${url}/jobA.mp4`);
    for (const end = Date.now() + 5000; Date.now() < end && !existsSync(`${dir}/started`); ) await new Promise((r) => setTimeout(r, 10));
    out.forget('jobA');
    expect((await p).status).toBe(404);
  });

  it('a reader that stops reading is cut after the idle time, for the zip and the mp4', async () => {
    for (const kind of ['zip', 'mp4'] as const) {
      const { out } = await setup('done', 4, { maxBytes: 100_000_000, idleMs: 200, ffmpegBin: fakeBin(`for a; do last="$a"; done; cat > /dev/null; head -c 30000000 /dev/zero > "$last"`), mp4MaxBytes: 40_000_000 });
      await fill(out, [0, 1, 2, 3], 10_000_000);
      let closed = false;
      const server = createServer((req, res) => {
        res.on('close', () => (closed = true));
        void out.serve('jobA', kind, req, res);
      });
      servers.push(server);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const sock = connect((server.address() as { port: number }).port, '127.0.0.1', () => {
        sock.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
        sock.pause();
      });
      sock.on('error', () => {});
      await vi.waitFor(() => expect(closed).toBe(true), { timeout: 8000, interval: 50 });
      sock.destroy();
    }
  });
});

describe.skipIf(!process.env.FFMPEG_BIN)('live ffmpeg', () => {
  it('assembles a real mp4 from small PNG frames', async () => {
    const mk = mkPng;
    const { out, url } = await setup('done', 3, { ffmpegBin: process.env.FFMPEG_BIN });
    const inner: Payments = { check: async () => ({ ok: false }), pay: async () => ({ ok: false, reason: 'x' }), verify: async (a) => ({ verdict: 'PASS', ssim: 1, tile_score: 1, laplace_ratio: 1, verify_ms: 1, png: new Uint8Array(Buffer.concat([mk(63, 41, 60 * a.k + 40), mk(63, 41, 250)])) }) };
    for (let k = 0; k < 3; k++) await out.wrap(inner).verify({ job_id: 'jobA', k } as never, '0x00' as never);
    const r = await fetch(`${url}/jobA.mp4`);
    expect(r.status).toBe(200);
    const buf = Buffer.from(await r.arrayBuffer());
    expect(buf.subarray(4, 8).toString('latin1')).toBe('ftyp');
    const f = join(mkdtempSync(join(tmpdir(), 'live-mp4-')), 'o.mp4');
    dirs.push(join(f, '..'));
    writeFileSync(f, buf);
    const { execFileSync } = await import('node:child_process');
    const probe = join(process.env.FFMPEG_BIN!, '..', 'ffprobe');
    const info = execFileSync(probe, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,width,height', '-of', 'csv=p=0', f]).toString().trim();
    expect(info).toBe('64,42,3');
    expect(tmpEntries()).toEqual([]);
  });
});
