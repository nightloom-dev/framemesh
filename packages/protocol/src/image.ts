// Серый, даунскейл, кроп для verifyFrame. Только Float64Array и + − × ÷: результат одинаков в Node и Chromium.
import type { RgbaImage } from './types.ts';

export interface Gray {
  width: number;
  height: number;
  data: Float64Array;
}

/** Строка y в яркости (BT.601 × alpha/255, 0…255 без округления): из RGBA на лету; Gray отдаётся как есть. */
function lumaRow(img: RgbaImage | Gray, y: number): Float64Array {
  const { width, data } = img;
  if (data instanceof Float64Array) return data.subarray(y * width, (y + 1) * width);
  const out = new Float64Array(width);
  for (let x = 0, i = 4 * y * width; x < width; x++, i += 4) {
    const l = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
    const a = data[i + 3]!;
    out[x] = a === 255 ? l : (l * a) / 255; // как на чёрном фоне; при a = 255 выражение прежнее
  }
  return out;
}

/** BT.601 luma, 0…255 без округления. */
export function toGray(img: RgbaImage): Gray {
  const { width, height } = img;
  const out = new Float64Array(width * height);
  for (let y = 0; y < height; y++) out.set(lumaRow(img, y), y * width);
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

/** Уменьшение усреднением по площади (dst ≤ src по обеим осям); RGBA — яркость считается на лету, без серой копии кадра. */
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

/** Квадрат size×size с углом (x, y); вызывающий проверил границы. */
export function crop(g: RgbaImage | Gray, x: number, y: number, size: number): Gray {
  const out = new Float64Array(size * size);
  for (let r = 0; r < size; r++) out.set(lumaRow(g, y + r).subarray(x, x + size), r * size);
  return { width: size, height: size, data: out };
}
