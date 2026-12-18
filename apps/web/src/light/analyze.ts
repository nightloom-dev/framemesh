// Анализ цвета кадра: пиксели 64×36 → FrameColor. Чистая функция без DOM: один и тот же кадр даёт один и тот же цвет.
import { CFG } from './config.ts';
import { chroma, hue, hueDistance, linearToOklab, linearToSrgb, srgbToLinear, type Oklab } from './color.ts';

export interface FrameColor {
  frameId: number;
  /** кадр без цвета: наибольшая хрома палитры ниже 0.03 */
  gray: boolean;
  /** пять цветов: самый насыщенный, самый большой по площади, самый тёмный, самый светлый, оставшийся */
  palette: Oklab[];
  /** самый большой по площади кластер с хромой выше 0.03 (у серого кадра — просто самый большой); цвет столбика штрихкода */
  dominant: Oklab;
  /** тон акцента в градусах; null — акцент белый */
  accentHue: number | null;
  /** 32 корзины яркости, наибольшая — 255 */
  histogram: Uint8Array;
}

const A = CFG.analysis;

type Pixels = ArrayLike<number>;

/** Яркость по линейным значениям; защита от светлячков: обрезка по 99-му перцентилю и медиана 3×3. */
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

/** Гистограмма яркости маленького кадра тем же способом, что в FrameColor: для эталона в Checks. */
export const lumaHistogram = (rgba: Pixels, w: number, h: number): Uint8Array => histogramOf(filteredLuma(rgba, w, h));

const dist2 = (p: Oklab, c: Oklab) => (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2;

/**
 * k-средних в OKLab с детерминированным стартом: первый центр — средний цвет кадра, каждый следующий — пиксель,
 * самый далёкий от выбранных. Возвращает непустые кластеры: средний цвет и площадь в пикселях.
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
    if (nearest[far] === 0) break; // все пиксели совпали с центрами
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

/** Индекс цвета палитры, который стал акцентом: самый насыщенный не ближе 30° к тону ошибки; -1 — акцент белый. */
export function accentIndex(palette: Oklab[]): number {
  const order = palette.map((_, i) => i).sort((i, j) => chroma(palette[j]!) - chroma(palette[i]!) || i - j);
  return order.find((i) => chroma(palette[i]!) >= A.grayChroma && hueDistance(hue(palette[i]!), A.errorHue) >= A.errorHueRange) ?? -1;
}

/** Кадр `w`×`h` (по умолчанию 64×36) в RGBA → палитра, доминирующий, акцент, гистограмма. */
export function analyze(frameId: number, rgba: Pixels, w: number = A.w, h: number = A.h): FrameColor {
  const n = w * h;
  const labs: Oklab[] = Array.from({ length: n }, (_, i) => linearToOklab(srgbToLinear(rgba[i * 4]!), srgbToLinear(rgba[i * 4 + 1]!), srgbToLinear(rgba[i * 4 + 2]!)));

  let groups = kmeans(labs, A.paletteSize);
  // ponytail: кластер меньше 1% площади (одиночный цветной пиксель) в палитру не идёт
  const solid = groups.filter((g) => g.area >= n * 0.01);
  if (solid.length) groups = solid;
  const largest = groups.reduce((a, b) => (b.area > a.area ? b : a));
  const rest = [...groups];
  /** забирает из оставшихся кластер с наибольшей оценкой; кластеров меньше пяти — повторяет самый большой */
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
