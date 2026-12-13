// Серый, даунскейл, кроп для verifyFrame. Только Float64Array и + − × ÷: результат одинаков в Node и Chromium.
import type { RgbaImage } from './types.ts';

export interface Gray {
  width: number;
  height: number;
  data: Float64Array;
}

/** BT.601 luma, 0…255 без округления. */
export function toGray(img: RgbaImage): Gray {
  const { width, height, data } = img;
  const out = new Float64Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = 0.299 * data[4 * i]! + 0.587 * data[4 * i + 1]! + 0.114 * data[4 * i + 2]!;
  return { width, height, data: out };
}

/** Веса пикселей источника для каждого пикселя приёмника: полуинтервал [d·s, (d+1)·s), дробные границы. */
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

/** Уменьшение усреднением по площади (dst ≤ src по обеим осям). */
export function downscale(g: Gray, width: number, height: number): Gray {
  const wx = axisWeights(g.width, width), wy = axisWeights(g.height, height);
  const tmp = new Float64Array(width * g.height);
  for (let y = 0; y < g.height; y++)
    for (let x = 0; x < width; x++) {
      const { from, w } = wx[x]!;
      let s = 0;
      for (let i = 0; i < w.length; i++) s += w[i]! * g.data[y * g.width + from + i]!;
      tmp[y * width + x] = s;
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

/** Квадрат size×size с углом (x, y); вызывающий проверил границы. */
export function crop(g: Gray, x: number, y: number, size: number): Gray {
  const out = new Float64Array(size * size);
  for (let r = 0; r < size; r++) out.set(g.data.subarray((y + r) * g.width + x, (y + r) * g.width + x + size), r * size);
  return { width: size, height: size, data: out };
}
