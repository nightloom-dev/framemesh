import { crc32 } from 'node:zlib';
import { decodePng, encodePng } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import { stripPng } from './png.ts';

const chunk = (type: string, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + body.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, body.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(body, 8);
  v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
};
const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const types = (png: Uint8Array): string[] => {
  const v = new DataView(png.buffer, png.byteOffset);
  const t: string[] = [];
  for (let p = 8; p < png.length; p += 12 + v.getUint32(p)) t.push(String.fromCharCode(...png.subarray(p + 4, p + 8)));
  return t;
};
/** Inserts metadata chunks right after IHDR (33 bytes in) and one before IEND. */
const withMeta = (png: Uint8Array, extra: Uint8Array[]): Uint8Array => {
  const parts = [png.subarray(0, 33), ...extra, png.subarray(33)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

describe('stripPng', () => {
  it('drops text, time, software and exif chunks and keeps the pixels identical', async () => {
    const data = new Uint8ClampedArray(16 * 8 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 7) % 256));
    const clean = await encodePng({ width: 16, height: 8, data });
    const dirty = withMeta(clean, [
      chunk('tEXt', text('Software\0Blender 4.5.17')),
      chunk('zTXt', text('x\0\0abc')),
      chunk('iTXt', text('cycles.ViewLayer.samples\0\0\0\0\0 12')),
      chunk('tIME', new Uint8Array(7)),
      chunk('eXIf', new Uint8Array(8)),
    ]);
    expect(types(dirty)).toContain('tEXt');
    const out = stripPng(dirty);
    expect(types(out.stripped).every((t) => ['IHDR', 'IDAT', 'IEND'].includes(t))).toBe(true);
    expect([out.width, out.height]).toEqual([16, 8]);
    // never decode `dirty`: the contract decoder accepts only IHDR PLTE tRNS IDAT IEND; compare with the pixels we encoded
    const b = await decodePng(out.stripped);
    expect(Buffer.from(b.data)).toEqual(Buffer.from(data));
  });
  it('rejects a PNG whose first chunk is not IHDR, and a bad IHDR length', async () => {
    const clean = await encodePng({ width: 2, height: 2, data: new Uint8ClampedArray(16) });
    const sig = clean.subarray(0, 8);
    const idatFirst = new Uint8Array([...sig, ...chunk('tEXt', text('a\0b')), ...clean.subarray(33)]);
    expect(() => stripPng(idatFirst)).toThrow(/IHDR/);
    const badIhdr = new Uint8Array([...sig, ...chunk('IHDR', new Uint8Array(12)), ...clean.subarray(33)]);
    expect(() => stripPng(badIhdr)).toThrow(/bad IHDR/);
  });
  it('rejects what is not a whole PNG', async () => {
    const clean = await encodePng({ width: 2, height: 2, data: new Uint8ClampedArray(16) });
    expect(() => stripPng(new Uint8Array([1, 2, 3]))).toThrow(/not a PNG/);
    expect(() => stripPng(clean.subarray(0, clean.length - 5))).toThrow(/truncated/); // last chunk cut short
    expect(() => stripPng(clean.subarray(0, clean.length - 12))).toThrow(/truncated/); // IEND missing
    expect(() => stripPng(clean.subarray(0, clean.length - 20))).toThrow(/truncated/); // IDAT cut short
    expect(() => stripPng(clean.subarray(0, 33))).toThrow(/truncated/); // IHDR only
  });
});
