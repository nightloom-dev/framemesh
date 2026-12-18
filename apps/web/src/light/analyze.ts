// Frame color analysis: 64×36 pixels → FrameColor. Pure function, no DOM: the same frame always gives the same color.
import { CFG } from './config.ts';
import { chroma, hue, hueDistance, linearToOklab, linearToSrgb, srgbToLinear, type FrameColor, type Oklab } from './color.ts';

export type { FrameColor } from './color.ts';


const A = CFG.analysis;

type Pixels = ArrayLike<number>;

/** Luminance from linear values; firefly guard: clip at the 99th percentile and a 3×3 median. */
function filteredLuma(rgba: Pixels, w: number, h: number): Float32Array {
  const n = w * h;
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = 0.2126 * srgbToLinear(rgba[i * 4]!) + 0.7152 * srgbToLinear(rgba[i * 4 + 1]!) + 0.0722 * srgbToLinear(rgba[i * 4 + 2]!);
  const sorted = Float32Array.from(raw).sort();
  const cap = sorted[Math.min(n - 1, Math.floor(A.firefly * n))]!;
  const out = new Float32Array(n);
  const win = new Float32Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let j = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          const yy = Math.min(h - 1, Math.max(0, y + dy));
          win[j++] = Math.min(cap, raw[yy * w + xx]!);
        }
      }
      win.sort();
      out[y * w + x] = win[4]!;
    }
  }
  return out;
}

function histogramOf(luma: Float32Array): Uint8Array {
  const bins = new Float64Array(A.histogramBins);
  for (const v of luma) bins[Math.min(A.histogramBins - 1, Math.floor(linearToSrgb(v) * A.histogramBins))]!++;
  const max = Math.max(...bins) || 1;
  return Uint8Array.from(bins, (b) => Math.round((b / max) * 255));
}

/** Luma histogram of a small frame, computed the same way as in FrameColor: for the reference render in Checks. */
export const lumaHistogram = (rgba: Pixels, w: number, h: number): Uint8Array => histogramOf(filteredLuma(rgba, w, h));

const dist2 = (p: Oklab, c: Oklab) => (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;

/**
 * k-means in OKLab with a deterministic start: the first center is the frame's mean color, each next one is the pixel
 * farthest from those already chosen. Returns non-empty clusters: mean color and area in pixels.
 */
function kmeans(labs: Oklab[], k: number): { color: Oklab; area: number }[] {
  const n = labs.length;
  const avg: Oklab = [0, 0, 0];
  for (const c of labs) for (let j = 0; j < 3; j++) avg[j]! += c[j]! / n;
  const centers: Oklab[] = [avg];
  const nearest = new Float64Array(n).fill(Infinity);
  while (centers.length < Math.min(k, n)) {
    const last = centers[centers.length - 1]!;
    let far = 0;
    for (let i = 0; i < n; i++) {
      nearest[i] = Math.min(nearest[i]!, dist2(labs[i]!, last));
      if (nearest[i]! > nearest[far]!) far = i;
    }
    if (nearest[far] === 0) break; // every pixel coincides with a center
    centers.push(labs[far]!);
  }
  let sums: { sum: Oklab; area: number }[] = [];
  for (let iter = 0; iter < A.kmeansIters; iter++) {
    sums = centers.map(() => ({ sum: [0, 0, 0], area: 0 }));
    for (const p of labs) {
      let best = 0;
      for (let c = 1; c < centers.length; c++) if (dist2(p, centers[c]!) < dist2(p, centers[best]!)) best = c;
      const s = sums[best]!;
      for (let j = 0; j < 3; j++) s.sum[j]! += p[j]!;
      s.area++;
    }
    sums.forEach((s, c) => {
      if (s.area) centers[c] = [s.sum[0] / s.area, s.sum[1] / s.area, s.sum[2] / s.area];
    });
  }
  return sums.flatMap((s, c) => (s.area ? [{ color: centers[c]!, area: s.area }] : []));
}

/** Index of the palette color used as the accent: the most saturated one at least 30° from the error hue; -1 means a white accent. */
export function accentIndex(palette: Oklab[]): number {
  const order = palette.map((_, i) => i).sort((i, j) => chroma(palette[j]!) - chroma(palette[i]!) || i - j);
  return order.find((i) => chroma(palette[i]!) >= A.grayChroma && hueDistance(hue(palette[i]!), A.errorHue) >= A.errorHueRange) ?? -1;
}

/** RGBA frame `w`×`h` (64×36 by default) → palette, dominant, accent, histogram. */
export function analyze(frameId: number, rgba: Pixels, w: number = A.w, h: number = A.h): FrameColor {
  const n = w * h;
  const labs: Oklab[] = Array.from({ length: n }, (_, i) => linearToOklab(srgbToLinear(rgba[i * 4]!), srgbToLinear(rgba[i * 4 + 1]!), srgbToLinear(rgba[i * 4 + 2]!)));

  let groups = kmeans(labs, A.paletteSize);
  // ponytail: a cluster under 1% of the area (a lone colored pixel) is kept out of the palette
  const solid = groups.filter((g) => g.area >= n * 0.01);
  if (solid.length) groups = solid;
  const largest = groups.reduce((a, b) => (b.area > a.area ? b : a));
  const rest = [...groups];
  /** takes the highest-scoring remaining cluster; with fewer than five clusters, repeats the largest */
  const take = (score: (c: { color: Oklab; area: number }) => number): Oklab => {
    if (!rest.length) return largest.color;
    let best = 0;
    for (let i = 1; i < rest.length; i++) if (score(rest[i]!) > score(rest[best]!)) best = i;
    return rest.splice(best, 1)[0]!.color;
  };
  const palette = [take((c) => chroma(c.color)), take((c) => c.area), take((c) => -c.color[0]), take((c) => c.color[0]), take((c) => c.area)];
  const gray = chroma(palette[0]!) < A.grayChroma;
  const accent = gray ? -1 : accentIndex(palette);
  const colored = groups.filter((g) => chroma(g.color) > A.grayChroma);
  const dominant = (colored.length ? colored.reduce((a, b) => (b.area > a.area ? b : a)) : largest).color;

  return { frameId, gray, palette, dominant, accentHue: accent < 0 ? null : hue(palette[accent]!), histogram: histogramOf(filteredLuma(rgba, w, h)) };
}
