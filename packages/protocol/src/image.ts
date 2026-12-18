// Gray, downscale, crop for verifyFrame. Float64Array and + − × ÷ only: identical results in Node and Chromium.
import type { RgbaImage } from './types.ts';

export interface Gray {
  width: number;
  height: number;
  data: Float64Array;
}

/** Row y as luma (BT.601, 0…255, unrounded): computed on the fly from RGBA; Gray is returned as is. */
function lumaRow(img: RgbaImage | Gray, y: number): Float64Array {
  const { width, data } = img;
  if (data instanceof Float64Array) return data.subarray(y * width, (y + 1) * width);
  const out = new Float64Array(width);
  for (let x = 0, i = 4 * y * width; x < width; x++, i += 4) out[x] = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
  return out;
}

/** BT.601 luma, 0…255, unrounded. */
export function toGray(img: RgbaImage): Gray {
  const { width, height } = img;
  const out = new Float64Array(width * height);
  for (let y = 0; y < height; y++) out.set(lumaRow(img, y), y * width);
  return { width, height, data: out };
}

/** Source pixel weights for each destination pixel: half-open interval [d·s, (d+1)·s), fractional bounds. */
function axisWeights(src: number, dst: number): { from: number; w: number[] }[] {
  const s = src / dst;
  return Array.from({ length: dst }, (_, d) => {
    const a = d * s, b = (d + 1) * s;
    const from = Math.floor(a);
    const w: number[] = [];
    for (let i = from; i < b && i < src; i++) w.push((Math.min(b, i + 1) - Math.max(a, i)) / s);
    return { from, w };
  });
}

/** Area-average downscale (dst ≤ src on both axes); for RGBA, luma is computed on the fly without a gray copy of the frame. */
export function downscale(g: RgbaImage | Gray, width: number, height: number): Gray {
  const wx = axisWeights(g.width, width), wy = axisWeights(g.height, height);
  const tmp = new Float64Array(width * g.height);
  for (let y = 0; y < g.height; y++) {
    const row = lumaRow(g, y);
    for (let x = 0; x < width; x++) {
      const { from, w } = wx[x]!;
      let s = 0;
      for (let i = 0; i < w.length; i++) s += w[i]! * row[from + i]!;
      tmp[y * width + x] = s;
    }
  }
  const out = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    const { from, w } = wy[y]!;
    for (let x = 0; x < width; x++) {
      let s = 0;
      for (let i = 0; i < w.length; i++) s += w[i]! * tmp[(from + i) * width + x]!;
      out[y * width + x] = s;
    }
  }
  return { width, height, data: out };
}

/** size×size square with its corner at (x, y); the caller has checked the bounds. */
export function crop(g: RgbaImage | Gray, x: number, y: number, size: number): Gray {
  const out = new Float64Array(size * size);
  for (let r = 0; r < size; r++) out.set(lumaRow(g, y + r).subarray(x, x + size), r * size);
  return { width: size, height: size, data: out };
}
