// PNG codec with no dependencies and no node:* (ADR-0005): no interlace, color types 0/2/4/6, bit depth 8/16.
import { MAX_FRAME_PIXELS, MAX_FRAME_SIDE } from './constants.ts';
import type { RgbaImage } from './types.ts';

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function pipe(stream: { writable: WritableStream; readable: ReadableStream<Uint8Array> }, input: Uint8Array, max: number): Promise<Uint8Array> {
  const w = stream.writable.getWriter();
  // copy only for the types: Uint8Array<ArrayBufferLike> is not a BufferSource in lib.dom
  w.write(new Uint8Array(input)).catch(() => {});
  w.close().catch(() => {});
  const parts: Uint8Array[] = [];
  let total = 0;
  const r = stream.readable.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await r.cancel().catch(() => {});
      throw new Error(`png: data longer than the expected ${max} bytes`);
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ADR-0009: only IHDR IDAT IEND, which Blender writes and stripPng keeps. Anything else (eXIf, pHYs, APNG, gAMA...)
// a browser or ffmpeg could display differently from what was checked; PLTE is not read, Chromium applies tRNS even to color types 0/2.
const CHUNKS = new Set('IHDR IDAT IEND'.split(' '));

export async function decodePng(png: Uint8Array, maxPixels = MAX_FRAME_PIXELS): Promise<RgbaImage> {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  if (png.length < 8 || SIG.some((s, i) => png[i] !== s)) throw new Error('png: no signature');
  let ihdr: Uint8Array | null = null;
  let iend = false;
  const idat: Uint8Array[] = [];
  for (let p = 8, first = true; p < png.length; first = false) {
    if (iend) throw new Error('png: data after IEND');
    if (p + 8 > png.length) throw new Error('png: chunk truncated');
    const len = dv.getUint32(p);
    const type = String.fromCharCode(png[p + 4]!, png[p + 5]!, png[p + 6]!, png[p + 7]!);
    if (p + 12 + len > png.length) throw new Error(`png: chunk ${type} truncated`);
    const body = png.subarray(p + 8, p + 8 + len);
    if (first && type !== 'IHDR') throw new Error(`png: first chunk is ${type}, not IHDR`);
    if (!CHUNKS.has(type)) throw new Error(`png: chunk ${type} not in the allowed list`);
    if (crc32(png.subarray(p + 4, p + 8 + len)) !== dv.getUint32(p + 8 + len)) throw new Error(`png: CRC mismatch in chunk ${type}`);
    if (type === 'IHDR') {
      if (ihdr) throw new Error('png: second IHDR');
      ihdr = body;
    } else if (type === 'IDAT') {
      idat.push(body); // IDATs are consecutive: any chunk between them (a second IHDR, IEND followed by data, a chunk not in the list) throws above
    } else {
      if (len) throw new Error('png: IEND is not empty');
      iend = true;
    }
    p += 12 + len;
  }
  if (!ihdr || ihdr.length !== 13) throw new Error('png: no IHDR');
  if (!iend) throw new Error('png: no IEND');
  if (!idat.length) throw new Error('png: no IDAT');
  const width = dv.getUint32(ihdr.byteOffset - png.byteOffset);
  const height = dv.getUint32(ihdr.byteOffset - png.byteOffset + 4);
  const depth = ihdr[8], color = ihdr[9], interlace = ihdr[12];
  const ch = CHANNELS[color!];
  if (!ch) throw new Error(`png: color type ${color} not supported`);
  if (depth !== 8 && depth !== 16) throw new Error(`png: bit depth ${depth} not supported`);
  if (ihdr[10] !== 0 || ihdr[11] !== 0) throw new Error('png: compression/filter method is not 0');
  if (interlace !== 0) throw new Error('png: interlace not supported');
  if (!width || !height || width > MAX_FRAME_SIDE || height > MAX_FRAME_SIDE) throw new Error(`png: invalid size ${width}x${height}`);
  if (width * height > maxPixels) throw new Error(`png: ${width}x${height} exceeds the limit of ${maxPixels} pixels`);

  const bpp = ch * (depth! / 8);
  const stride = width * bpp;
  const expected = height * (1 + stride);
  const joined = new Uint8Array(idat.reduce((n, c) => n + c.length, 0));
  idat.reduce((o, c) => (joined.set(c, o), o + c.length), 0);
  const raw = await pipe(new DecompressionStream('deflate'), joined, expected).catch((e) => {
    throw new Error(`png: IDAT cannot be inflated: ${e instanceof Error ? e.message : e}`);
  });
  if (raw.length !== expected) throw new Error('png: IDAT shorter than expected');

  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (1 + stride)]!;
    const src = y * (1 + stride) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i]!;
      const a = i >= bpp ? rows[dst + i - bpp]! : 0;
      const b = y ? rows[dst - stride + i]! : 0;
      const c = y && i >= bpp ? rows[dst - stride + i - bpp]! : 0;
      let v: number;
      switch (f) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: {
          const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: throw new Error(`png: unknown filter type ${f}`);
      }
      rows[dst + i] = v & 255;
    }
  }

  const data = new Uint8ClampedArray(width * height * 4);
  const step = depth! / 8; // 16 bit → high byte
  for (let n = 0; n < width * height; n++) {
    const s = n * bpp;
    const o = n * 4;
    // transparency is rejected: Studio draws alpha over black, ffmpeg (yuv420p) drops it, so the two views would not share one luma
    // 16 bit: the full alpha sample (both bytes) must be 65535
    if (ch === 2 || ch === 4) for (let j = 0; j < step; j++) if (rows[s + (ch - 1) * step + j] !== 255) throw new Error('png: transparency not accepted');
    const r = rows[s]!;
    const gy = ch < 3; // gray (0/4): G and B = first channel
    data[o] = r;
    data[o + 1] = gy ? r : rows[s + step]!;
    data[o + 2] = gy ? r : rows[s + 2 * step]!;
    data[o + 3] = 255; // transparency rejected above
  }
  return { width, height, data };
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  dv.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

export async function encodePng(img: RgbaImage): Promise<Uint8Array> {
  const { width, height, data } = img;
  const side = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_FRAME_SIDE;
  if (!side(width) || !side(height)) throw new Error(`png: invalid size ${width}x${height}`);
  if (data.length !== width * height * 4) throw new Error('png: data does not match the size');
  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride)); // filter byte 0 is already zero
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
  const z = await pipe(new CompressionStream('deflate'), raw, Infinity);
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array(SIG), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
}
