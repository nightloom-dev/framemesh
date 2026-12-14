// output.zip and output.mp4 of an ended job (SPEC 6.1; docs/modules/coordinator-output.md).
// The decrypted PNG of a frame exists only inside `verifyFrame`; `wrap` keeps it in memory when the verdict is PASS.
// zip: "stored" method written here, streamed; mp4: one ffmpeg child at a time, no shell, nothing left in the temp dir.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import type { JobStatus } from '@framemesh/protocol';
import type { Payments } from './core.ts';
import { isExecutable } from './network.ts';

export const DEFAULT_OUTPUT_MAX_BYTES = 256 * 1024 * 1024;
/** the zip has no zip64 records: the total must stay below 4 GiB */
export const MAX_OUTPUT_MAX_BYTES = 1024 * 1024 * 1024;
export const DEFAULT_FFMPEG_TIMEOUT_MS = 120_000;
export const DEFAULT_MP4_MAX_BYTES = 64 * 1024 * 1024;
export const MP4_FPS = 24;
/** a response whose reader moves no bytes for this long is cut: its frames are not held in memory by a stalled client */
export const RESPONSE_IDLE_MS = 30_000;

export interface OutputOptions {
  /** memory held for the decrypted frames of all jobs (also the most one job may take) */
  maxBytes?: number;
  /** absent, or not an executable file: the mp4 route answers 503 */
  ffmpegBin?: string;
  ffmpegTimeoutMs?: number;
  mp4MaxBytes?: number;
  /** idle limit of a response (default RESPONSE_IDLE_MS); tests shorten it */
  idleMs?: number;
  /** where the ffmpeg temp directory is made (default os.tmpdir()); tests give their own */
  tmpDir?: string;
  /** state and frame count of a job; undefined = unknown job */
  job(id: string): { status: JobStatus; frames: number } | undefined;
  log?: (msg: string) => void;
}

interface Stored {
  frames: Map<number, { png: Uint8Array; crc: number }>;
  /** frame bytes plus the cached mp4: what counts against the cap */
  bytes: number;
  mp4?: Buffer;
  /** raised by every stored frame: an assembly or a refusal made for an older number is out of date */
  gen: number;
  /** the gen for which the mp4 turned out too large to keep: answered 413 without another ffmpeg run */
  tooLarge?: number;
  /** a frame did not fit: this job has no complete output */
  overflow: boolean;
}

class OutputError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** the only names that appear inside the archive and the temp directory: from the frame number, never from a client */
export const frameName = (k: number) => `frame_${String(k + 1).padStart(4, '0')}.png`;

/** the PNG up to the end of its IEND chunk (the decoder stops there, so anything after it was never verified); undefined = no IEND */
export function trimPng(png: Uint8Array): Uint8Array | undefined {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let p = 8; p + 12 <= png.length; ) {
    const len = dv.getUint32(p);
    const end = p + 12 + len;
    if (end > png.length) return undefined;
    if (png[p + 4] === 0x49 && png[p + 5] === 0x45 && png[p + 6] === 0x4e && png[p + 7] === 0x44) return png.subarray(0, end);
    p = end;
  }
  return undefined;
}

/** resolves on the first of the events and leaves no listener of the others behind */
const waitFor = (em: NodeJS.EventEmitter, events: string[]) =>
  new Promise<void>((resolve) => {
    const done = () => {
      for (const e of events) em.off(e, done);
      resolve();
    };
    for (const e of events) em.on(e, done);
  });

const u16 = (n: number) => Buffer.from([n & 255, (n >>> 8) & 255]);
const u32 = (n: number) => Buffer.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
const DOS_DATE = 0x21; // 1980-01-01, time 0: the archive does not depend on the clock

export function createOutput(o: OutputOptions) {
  const maxBytes = o.maxBytes ?? DEFAULT_OUTPUT_MAX_BYTES;
  const timeoutMs = o.ffmpegTimeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS;
  const mp4Max = o.mp4MaxBytes ?? DEFAULT_MP4_MAX_BYTES;
  const log = (m: string) => o.log?.(m);
  const store = new Map<string, Stored>();
  let total = 0;
  const FINAL = ['done', 'failed', 'cancelled'];

  const drop = (job: string) => {
    const s = store.get(job);
    if (s) total -= s.bytes;
    store.delete(job);
  };

  /** finished jobs go oldest first until `need` more bytes fit; a running job is never taken from */
  const makeRoom = (job: string, need: number) => {
    for (const [other] of store) {
      if (total + need <= maxBytes) break;
      if (other !== job && FINAL.includes(o.job(other)?.status ?? 'cancelled')) {
        builds.get(other)?.ac.abort();
        drop(other);
      }
    }
    return total + need <= maxBytes;
  };

  function record(job: string, k: number, png: Uint8Array) {
    let s = store.get(job);
    if (!s) store.set(job, (s = { frames: new Map(), bytes: 0, overflow: false, gen: 0 }));
    if (s.overflow || s.frames.has(k)) return;
    if (!makeRoom(job, png.length)) {
      s.overflow = true;
      total -= s.bytes;
      s.bytes = 0;
      s.mp4 = undefined;
      s.frames.clear();
      log(`output of job ${job} does not fit the ${maxBytes} byte cap: no archive for it`);
      return;
    }
    // a new frame makes the cached mp4 (and a remembered refusal) out of date
    if (s.mp4) {
      total -= s.mp4.length;
      s.bytes -= s.mp4.length;
      s.mp4 = undefined;
    }
    s.tooLarge = undefined;
    s.gen++;
    s.frames.set(k, { png, crc: crc32(png) });
    s.bytes += png.length;
    total += png.length;
  }

  // ---- ffmpeg: one at a time, the result kept per job ----
  /** a started assembly runs to its end (the time limit applies), whoever is still waiting; forget or eviction stops it */
  const builds = new Map<string, { p: Promise<Buffer>; ac: AbortController; gen: number }>();
  let tail: Promise<unknown> = Promise.resolve();

  async function runFfmpeg(bin: string, pngs: Uint8Array[], signal: AbortSignal): Promise<Buffer> {
    const dir = await mkdtemp(join(o.tmpDir ?? tmpdir(), 'framemesh-mp4-'));
    try {
      const out = join(dir, 'output.mp4');
      // yuv420p needs even sides; the PNGs come on stdin, so only the result touches the disk
      const args = [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(MP4_FPS), '-i', 'pipe:0',
        '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
        '-fs', String(mp4Max + 1), out,
      ];
      const child = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'], shell: false });
      let why: 'timeout' | 'aborted' | undefined;
      const kill = (r: 'timeout' | 'aborted') => {
        why ??= r;
        child.kill('SIGKILL');
      };
      const timer = setTimeout(() => kill('timeout'), timeoutMs);
      const onAbort = () => kill('aborted');
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      let err = '';
      child.stderr.on('data', (c: Buffer) => (err = (err + c.toString('latin1')).slice(-400)));
      child.stdin.on('error', () => {}); // the child may exit before it has read everything
      const exit = new Promise<number | null>((resolve) => {
        child.on('error', () => resolve(null));
        child.on('exit', (code) => resolve(code)); // not 'close': a grandchild may keep the pipes open
      });
      try {
        for (const png of pngs) {
          if (child.stdin.destroyed || why) break;
          if (!child.stdin.write(png)) await waitFor(child.stdin, ['drain', 'close']);
        }
        child.stdin.end();
        const code = await exit;
        if (why === 'timeout') throw new OutputError(504, 'ffmpeg ran past its time limit');
        if (why === 'aborted') throw new OutputError(404, 'not found'); // forgotten or evicted meanwhile
        if (code !== 0) {
          log(`ffmpeg failed with code ${code}: ${err.replace(/[^\x20-\x7e]/g, '?').trim()}`);
          throw new OutputError(502, 'ffmpeg failed');
        }
        const size = (await stat(out)).size;
        if (size > mp4Max) throw new OutputError(413, 'output.mp4 exceeds the size cap');
        return await readFile(out);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  function build(job: string, bin: string, pngs: Uint8Array[], gen: number) {
    let b = builds.get(job);
    // an assembly started for fewer frames is not joined: its result is right only for its own waiters
    if (!b || b.gen !== gen) {
      const ac = new AbortController();
      const prev = tail;
      const p = (async () => {
        await prev;
        if (ac.signal.aborted) throw new OutputError(404, 'not found');
        const buf = await runFfmpeg(bin, pngs, ac.signal);
        // cached (and counted against the cap) only for the frames it was built from; if the bytes cannot fit
        // even after finished jobs made room, that is remembered and the next requests get 413 without a run
        const s = store.get(job);
        if (s && !ac.signal.aborted && s.gen === gen) {
          if (!makeRoom(job, buf.length)) {
            s.tooLarge = gen;
            throw new OutputError(413, 'output.mp4 does not fit the memory cap');
          }
          s.mp4 = buf;
          s.bytes += buf.length;
          total += buf.length;
        }
        return buf;
      })();
      tail = p.catch(() => {});
      const mine = (b = { p, ac, gen });
      builds.set(job, mine);
      const clear = () => builds.get(job) === mine && builds.delete(job);
      p.then(clear, clear);
    }
    return b;
  }

  const idle = (res: ServerResponse) => void res.setTimeout(o.idleMs ?? RESPONSE_IDLE_MS, () => res.destroy());

  const fail = (res: ServerResponse, status: number, message: string) => {
    if (res.headersSent || res.writableEnded) return;
    const body = JSON.stringify({ error: message });
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  };

  /** every write waits for the socket; a closed socket ends the stream */
  async function write(res: ServerResponse, chunk: Uint8Array) {
    if (res.destroyed) return false;
    if (res.write(chunk)) return true;
    await waitFor(res, ['drain', 'close']); // a stalled reader is cut by the idle limit (`idle`), which closes the response
    return !res.destroyed;
  }

  function zipLayout(s: Stored) {
    const count = s.frames.size;
    const ks = [...s.frames.keys()].sort((a, b) => a - b);
    const entries = ks.map((k) => ({ name: Buffer.from(frameName(k), 'ascii'), f: s.frames.get(k)! }));
    let offset = 0;
    const heads = entries.map((e) => {
      const h = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(DOS_DATE), u32(e.f.crc), u32(e.f.png.length), u32(e.f.png.length), u16(e.name.length), u16(0), e.name]);
      const at = offset;
      offset += h.length + e.f.png.length;
      return { h, at };
    });
    const central = Buffer.concat(
      entries.map((e, i) =>
        Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(DOS_DATE), u32(e.f.crc), u32(e.f.png.length), u32(e.f.png.length), u16(e.name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(heads[i]!.at), e.name]),
      ),
    );
    const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(count), u16(count), u32(central.length), u32(offset), u16(0)]);
    return { entries, heads, central, end, offset };
  }

  async function sendZip(res: ServerResponse, s: Stored) {
    const { entries, heads, central, end, offset } = zipLayout(s);
    idle(res);
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="output.zip"',
      'Content-Length': offset + central.length + end.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    for (let i = 0; i < entries.length; i++) {
      if (!(await write(res, heads[i]!.h)) || !(await write(res, entries[i]!.f.png))) return;
    }
    res.end(Buffer.concat([central, end]));
  }

  /** the cached mp4 of the job's frames, or a new assembly; throws OutputError */
  async function mp4Of(job: string, s: Stored): Promise<Buffer> {
    if (s.tooLarge === s.gen) throw new OutputError(413, 'output.mp4 does not fit the memory cap');
    if (s.mp4) return s.mp4;
    const bin = o.ffmpegBin;
    if (!bin || !isExecutable(bin)) throw new OutputError(503, 'ffmpeg is not available');
    return build(job, bin, [...s.frames.keys()].sort((x, y) => x - y).map((k) => s.frames.get(k)!.png), s.gen).p;
  }

  return {
    /** the bytes `serve` would send, for the Replay record; undefined when there is no output (job not ended, no frames,
     *  over the cap, no ffmpeg, failed build). Never throws. */
    async bytes(job: string, kind: 'zip' | 'mp4'): Promise<Uint8Array | undefined> {
      try {
        const s = store.get(job);
        if (!FINAL.includes(o.job(job)?.status ?? '') || !s || s.overflow || !s.frames.size) return undefined;
        if (kind === 'mp4') return await mp4Of(job, s);
        const { entries, heads, central, end } = zipLayout(s);
        return Buffer.concat([...entries.flatMap((e, i) => [heads[i]!.h, e.f.png]), central, end]);
      } catch (err) {
        log(`output.${kind} of job ${job} for the record not available: ${err instanceof OutputError ? err.message : 'error'}`);
        return undefined;
      }
    },

    /** around the payment agent: a PASS keeps its decrypted PNG for the archive */
    wrap(inner: Payments): Payments {
      return {
        ...inner,
        async verify(attempt, preimage) {
          const r = await inner.verify(attempt, preimage);
          const png = r.verdict === 'PASS' && r.png ? trimPng(r.png) : undefined;
          if (png) record(attempt.job_id, attempt.k, png);
          return r;
        },
      };
    },

    /** the job is forgotten: frames and mp4 go, an assembly in progress is stopped */
    forget(job: string) {
      drop(job);
      builds.get(job)?.ac.abort();
    },

    /** GET /api/jobs/:id/output.{zip,mp4}; answers on `res` itself */
    async serve(job: string, kind: 'zip' | 'mp4', _req: IncomingMessage, res: ServerResponse) {
      const info = o.job(job);
      if (!info) return fail(res, 404, 'not found');
      if (!FINAL.includes(info.status)) return fail(res, 409, 'job has not ended');
      const s = store.get(job);
      if (s?.overflow) return fail(res, 413, 'output exceeds the size cap');
      if (!s || !s.frames.size) return fail(res, 404, 'output is not available');
      if (kind === 'zip') return sendZip(res, s);

      let buf: Buffer;
      try {
        buf = await mp4Of(job, s);
      } catch (err) {
        if (err instanceof OutputError) return fail(res, err.status, err.message);
        log('output.mp4 failed');
        return fail(res, 500, 'internal error');
      }
      idle(res);
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Disposition': 'attachment; filename="output.mp4"',
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(buf);
    },
  };
}

export type Output = ReturnType<typeof createOutput>;
