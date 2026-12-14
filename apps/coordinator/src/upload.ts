// Upload of an artist's own .blend (SPEC 8.3): multipart through Request.formData(), checked in memory, written only when valid.
import { createReadStream, lstatSync, mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip, createZstdDecompress } from 'node:zlib';
import { GENERATED_JOB_ID, JOB_ID } from './ids.ts';
import { MAX_FRAME_PIXELS, REF_WIDTH, TILE_SIZE } from '@framemesh/protocol';
import type { Resolution } from '@framemesh/protocol';

export const MAX_BLEND_BYTES = 25 * 1024 * 1024;
/** multipart framing and the small fields on top of the file */
const FORM_OVERHEAD = 64 * 1024;
/** the largest side the reference code accepts (refs.ts) */
const MAX_SIDE = 8192;
export const MAX_UPLOAD_FRAMES = 48;
export const DEFAULT_UPLOAD_RES: Resolution = { width: 384, height: 216 };
export const DEFAULT_UPLOAD_SPP = 16;
const MAX_UPLOAD_SPP = 256;
/** the file name inside a job's directory; the client's file name is never used */
/** parts a valid form can have: blend, frames, price, width, height, spp (and a spare) */
const MAX_PARTS = 8;
/** upload bodies being read or parsed at once, in the whole process (bounds memory and event-loop stalls), and per client key */
const MAX_CONCURRENT_UPLOADS = 4;
const MAX_UPLOADS_PER_KEY = 1;
/** a body must be complete this long after its slot was taken; then the request is cut */
const READ_DEADLINE_MS = 60_000;
/** the header block of a part must end this close to its delimiter */
const MAX_PART_HEADER = 1024;
const active = new Map<string, number>();
let activeUploads = 0;
/** the only Content-Type taken: one boundary, bare or in plain quotes (.NET and PowerShell quote it), no other parameter, media type in any letter case; the Request is built from the captured boundary */
const CONTENT_TYPE = /^multipart\/form-data;\s*boundary=(?:"([0-9A-Za-z'()+_,./:=?-]{1,70})"|([0-9A-Za-z'()+_,./:=?-]{1,70}))$/i;
export const SCENE_FILE = 'scene.blend';

/** An error the shell turns into an HTTP answer. */
export class UploadError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** A frame size the references can work with: at least the reference width and the tile height. */
export function checkResolution(width: unknown, height: unknown): Resolution {
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);
  if (!ok(width) || !ok(height)) throw new UploadError(400, 'width and height must be integers');
  if (width < REF_WIDTH || height < TILE_SIZE) throw new UploadError(400, `resolution must be at least ${REF_WIDTH}x${TILE_SIZE}`);
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_FRAME_PIXELS) throw new UploadError(400, `resolution is above the maximum (${MAX_FRAME_PIXELS} pixels)`);
  return { width, height };
}

const MAGIC = Buffer.from('BLENDER');

/** First bytes of a gzip or zstd stream after decompression, without inflating the rest. */
async function head(buf: Buffer, kind: 'gzip' | 'zstd'): Promise<Buffer> {
  const dec = kind === 'gzip' ? createGunzip() : createZstdDecompress();
  let got = Buffer.alloc(0);
  try {
    for await (const c of Readable.from([buf]).pipe(dec) as AsyncIterable<Buffer>) {
      got = Buffer.concat([got, c]);
      if (got.length >= MAGIC.length) break;
    }
  } catch {
    // a broken stream is not a .blend
  } finally {
    dec.destroy();
  }
  return got.subarray(0, MAGIC.length);
}

/** SPEC 8.3: starts with BLENDER, or is gzip / zstd and starts with BLENDER once unpacked. */
export async function isBlend(buf: Buffer): Promise<boolean> {
  if (buf.subarray(0, 7).equals(MAGIC)) return true;
  if (buf[0] === 0x1f && buf[1] === 0x8b) return (await head(buf, 'gzip')).equals(MAGIC);
  if (buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd) return (await head(buf, 'zstd')).equals(MAGIC);
  return false;
}

export interface ParsedUpload {
  /** the form's text fields, as sent (`frames`, `price`, `width`, `height`, `spp`) */
  fields: Record<string, string>;
  res: Resolution;
  spp: number;
  /** the validated file; nothing of it is on disk yet */
  file: Buffer;
}

/** Reads the request body, at most `limit` bytes: undefined when it is longer (the rest is not read). */
async function readCapped(req: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  const len = Number(req.headers['content-length']);
  if (Number.isFinite(len) && len > limit) return undefined;
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    n += c.length;
    if (n > limit) return undefined;
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

const FIELDS = new Set(['blend', 'frames', 'price', 'width', 'height', 'spp']);

/** multipart/form-data: field `blend` (the file) and optional `frames`, `price`, `width`, `height`, `spp`. Nothing is written here. */
export async function parseUpload(req: IncomingMessage, key: string): Promise<ParsedUpload> {
  const m = CONTENT_TYPE.exec(req.headers['content-type'] ?? '');
  if (!m) throw new UploadError(400, 'content type must be multipart/form-data with one boundary');
  if (activeUploads >= MAX_CONCURRENT_UPLOADS || (active.get(key) ?? 0) >= MAX_UPLOADS_PER_KEY) throw new UploadError(503, 'too many uploads at once, try again later');
  activeUploads++;
  active.set(key, (active.get(key) ?? 0) + 1);
  let timedOut = false;
  const timer = setTimeout(() => ((timedOut = true), req.destroy()), READ_DEADLINE_MS);
  try {
    return await parse(req, (m[1] ?? m[2])!, () => timedOut);
  } finally {
    clearTimeout(timer);
    activeUploads--;
    if (active.get(key) === 1) active.delete(key);
    else active.set(key, (active.get(key) ?? 1) - 1);
  }
}

/** The delimiters of the body, counted by plain search: formData() parses every part synchronously, so a hostile body must not reach it. */
function badParts(body: Buffer, boundary: string): string | undefined {
  const delim = Buffer.from(`--${boundary}`);
  const end = Buffer.from('\r\n\r\n');
  let n = 0;
  for (let i = body.indexOf(delim); i !== -1; i = body.indexOf(delim, i + delim.length)) {
    if (++n > MAX_PARTS + 1) return 'too many form parts'; // + the closing delimiter
    const from = i + delim.length;
    if (body[from] === 0x2d && body[from + 1] === 0x2d) continue; // the closing delimiter
    if (body.subarray(from, from + MAX_PART_HEADER + end.length).indexOf(end) === -1) return 'form part header too long';
  }
  return undefined;
}

async function parse(req: IncomingMessage, boundary: string, timedOut: () => boolean): Promise<ParsedUpload> {
  let body: Buffer | undefined;
  try {
    body = await readCapped(req, MAX_BLEND_BYTES + FORM_OVERHEAD);
  } catch (err) {
    if (timedOut()) throw new UploadError(408, 'upload too slow');
    throw err;
  }
  if (!body) throw new UploadError(413, 'upload too large');
  const bad = badParts(body, boundary);
  if (bad) throw new UploadError(400, bad);
  let form: FormData;
  try {
    form = await new Request('http://localhost/', { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, body: new Uint8Array(body) }).formData();
  } catch {
    throw new UploadError(400, 'body is not valid multipart/form-data');
  }
  const fields: Record<string, string> = {};
  let file: Buffer | undefined;
  for (const [name, v] of form) {
    if (!FIELDS.has(name)) throw new UploadError(400, 'unknown form field');
    if (name === 'blend') {
      if (typeof v === 'string' || file) throw new UploadError(400, 'blend must be one file');
      if (v.size > MAX_BLEND_BYTES) throw new UploadError(413, 'file is larger than 25 MB');
      file = Buffer.from(await v.arrayBuffer());
    } else {
      if (typeof v !== 'string' || Object.hasOwn(fields, name)) throw new UploadError(400, `bad field ${name}`);
      fields[name] = v;
    }
  }
  if (!file) throw new UploadError(400, 'field blend (the file) is missing');
  if (!(await isBlend(file))) throw new UploadError(400, 'not a .blend file');
  const num = (name: string) => (fields[name] === undefined ? undefined : /^\d{1,9}$/.test(fields[name]) ? Number(fields[name]) : NaN);
  const res = checkResolution(num('width') ?? DEFAULT_UPLOAD_RES.width, num('height') ?? DEFAULT_UPLOAD_RES.height);
  const spp = num('spp') ?? DEFAULT_UPLOAD_SPP;
  if (!(spp >= 1 && spp <= MAX_UPLOAD_SPP)) throw new UploadError(400, `spp must be an integer from 1 to ${MAX_UPLOAD_SPP}`);
  return { fields, res, spp, file };
}

export interface UploadStore {
  /** writes the scene of a job; the job id is ours (never the client's), and the path is checked to stay inside the job's directory */
  save(job_id: string, file: Uint8Array): void;
  /** the directory that holds `scene.blend` of the job (for the reference renderer), undefined when there is none */
  dirOf(job_id: string): string | undefined;
  /** SceneStore of the HTTP shell */
  open(job_id: string): Promise<{ size: number; body: Readable } | undefined>;
  remove(job_id: string): void;
  /** removes what an earlier run left: directories named exactly like a generated job id that hold nothing but scene.blend; anything else stays */
  sweep(): void;
}

export function createUploadStore(root: string): UploadStore {
  const base = resolve(root);
  const dirOf = (job_id: string) => {
    const d = resolve(base, job_id);
    // a job id is generated by the shell; this is the second lock against a path that leaves the store
    if (!JOB_ID.test(job_id) || !d.startsWith(base + sep)) throw new Error('bad job id');
    return d;
  };
  /** unlink the scene, then a non-recursive rmdir: a directory with anything else in it, a file or a symlink stays untouched */
  const drop = (d: string) => {
    try {
      if (!lstatSync(d).isDirectory()) return;
      for (const n of readdirSync(d)) if (n !== SCENE_FILE) return;
      unlinkSync(join(d, SCENE_FILE));
    } catch {
      // nothing to remove, or not ours
    }
    try {
      rmdirSync(d);
    } catch {
      // not empty or gone
    }
  };
  return {
    save(job_id, file) {
      const d = dirOf(job_id);
      try {
        mkdirSync(d, { recursive: true, mode: 0o700 });
        writeFileSync(join(d, SCENE_FILE), file, { mode: 0o600 });
      } catch (err) {
        drop(d); // a failed write leaves no directory of a job that will not exist
        throw err;
      }
    },
    dirOf(job_id) {
      try {
        const d = dirOf(job_id);
        return statSync(join(d, SCENE_FILE), { throwIfNoEntry: false })?.isFile() ? d : undefined;
      } catch {
        return undefined;
      }
    },
    async open(job_id) {
      const d = this.dirOf(job_id);
      if (!d) return undefined;
      const p = join(d, SCENE_FILE);
      return { size: statSync(p).size, body: createReadStream(p) };
    },
    sweep() {
      let names: string[] = [];
      try {
        names = readdirSync(base);
      } catch {
        // no directory yet
      }
      for (const n of names) if (GENERATED_JOB_ID.test(n)) drop(join(base, n));
    },
    remove(job_id) {
      try {
        drop(dirOf(job_id));
      } catch {
        // a bad id has no directory
      }
    },
  };
}
