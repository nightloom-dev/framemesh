// SSIM (Wang et al.) and variance of the Laplacian. Only + − × ÷; sqrt/exp only for the kernel, computed once.
import type { Gray } from './image.ts';

const WIN = 11, SIGMA = 1.5, K1 = 0.01, K2 = 0.03, L = 255;
const C1 = (K1 * L) * (K1 * L), C2 = (K2 * L) * (K2 * L);

/** Normalized 1D Gaussian kernel; the 11×11 2D window is its outer product. */
export const KERNEL: Float64Array = (() => {
  const k = Float64Array.from({ length: WIN }, (_, i) => Math.exp(-((i - 5) * (i - 5)) / (2 * SIGMA * SIGMA)));
  const sum = k.reduce((s, v) => s + v, 0);
  return k.map((v) => v / sum);
})();

/** "valid" Gaussian filter: the result is (w−10)×(h−10). */
function filter(src: Float64Array, w: number, h: number): Float64Array {
  const ow = w - WIN + 1, oh = h - WIN + 1;
  const tmp = new Float64Array(ow * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < ow; x++) {
      let s = 0;
      for (let i = 0; i < WIN; i++) s += KERNEL[i]! * src[y * w + x + i]!;
      tmp[y * ow + x] = s;
    }
  const out = new Float64Array(ow * oh);
  for (let y = 0; y < oh; y++)
    for (let x = 0; x < ow; x++) {
      let s = 0;
      for (let i = 0; i < WIN; i++) s += KERNEL[i]! * tmp[(y + i) * ow + x]!;
      out[y * ow + x] = s;
    }
  return out;
}

/** Mean SSIM over windows; images of different sizes or smaller than the window → 0. */
export function ssim(a: Gray, b: Gray): number {
  const { width: w, height: h } = a;
  if (b.width !== w || b.height !== h || w < WIN || h < WIN) return 0;
  const aa = a.data.map((v) => v * v), bb = b.data.map((v) => v * v), ab = a.data.map((v, i) => v * b.data[i]!);
  const ma = filter(a.data, w, h), mb = filter(b.data, w, h);
  const saa = filter(aa, w, h), sbb = filter(bb, w, h), sab = filter(ab, w, h);
  let total = 0;
  for (let i = 0; i < ma.length; i++) {
    const m1 = ma[i]!, m2 = mb[i]!;
    const v1 = saa[i]! - m1 * m1, v2 = sbb[i]! - m2 * m2, cov = sab[i]! - m1 * m2;
    total += ((2 * m1 * m2 + C1) * (2 * cov + C2)) / ((m1 * m1 + m2 * m2 + C1) * (v1 + v2 + C2));
  }
  return total / ma.length;
}

/** Variance of the 3×3 Laplacian ([0 1 0; 1 −4 1; 0 1 0]) over interior pixels; smaller than 3×3 → 0. */
export function laplacianVariance(g: Gray): number {
  const { width: w, height: h, data: d } = g;
  if (w < 3 || h < 3) return 0;
  const lap = (i: number) => d[i - 1]! + d[i + 1]! + d[i - w]! + d[i + w]! - 4 * d[i]!;
  const n = (w - 2) * (h - 2);
  let sum = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) sum += lap(y * w + x);
  const mean = sum / n;
  let sq = 0; // two-pass: avoids the catastrophic cancellation of E[v²] − E[v]²
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) sq += (lap(y * w + x) - mean) ** 2;
  return sq / n;
}
