const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Chunks that decoding needs. Everything else (tEXt, zTXt, iTXt, tIME, eXIf, gAMA, ...) is dropped:
// Blender writes render time, samples and its version there.
const KEEP = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND']);

export interface PngInfo {
  width: number;
  height: number;
  /** The same PNG with only the critical chunks (and tRNS): identical pixels, no metadata. */
  stripped: Uint8Array;
}

/** Walks the chunks of a PNG, keeps the ones decoding needs. Throws on a stream that is not a well-formed PNG. */
export function stripPng(png: Uint8Array): PngInfo {
  if (png.length < 8 || SIGNATURE.some((b, i) => png[i] !== b)) throw new Error('not a PNG');
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [png.subarray(0, 8)];
  let pos = 8;
  let size: [number, number] | null = null;
  let ended = false;
  while (pos + 12 <= png.length && !ended) {
    const len = view.getUint32(pos);
    const end = pos + 12 + len;
    if (end > png.length) throw new Error('truncated PNG');
    const type = String.fromCharCode(png[pos + 4]!, png[pos + 5]!, png[pos + 6]!, png[pos + 7]!);
    if (!size && type !== 'IHDR') throw new Error('PNG does not start with IHDR');
    if (type === 'IHDR') {
      if (len !== 13) throw new Error('bad IHDR');
      size = [view.getUint32(pos + 8), view.getUint32(pos + 12)];
    }
    if (KEEP.has(type)) parts.push(png.subarray(pos, end));
    ended = type === 'IEND';
    pos = end;
  }
  if (!size || !ended) throw new Error('truncated PNG');
  const stripped = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    stripped.set(p, o);
    o += p.length;
  }
  return { width: size[0], height: size[1], stripped };
}
