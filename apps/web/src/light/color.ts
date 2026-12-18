// Цвет кадра: вся работа в OKLab / OKLCH (Björn Ottosson, 2020). Без DOM.
import { CFG } from './config.ts';

export type Oklab = [L: number, a: number, b: number];

const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** Байт sRGB → линейное значение 0..1. */
export const srgbToLinear = (byte: number): number => SRGB_TO_LINEAR[byte]!;

/** Линейное значение 0..1 → гамма-кодированное sRGB 0..1. */
export const linearToSrgb = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function linearToOklab(r: number, g: number, b: number): Oklab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToLinear([L, a, b]: Oklab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export const chroma = (c: Oklab): number => Math.hypot(c[1], c[2]);

/** Тон в градусах 0..360. */
export const hue = (c: Oklab): number => ((Math.atan2(c[2], c[1]) * 180) / Math.PI + 360) % 360;

export const fromLch = (l: number, c: number, h: number): Oklab => [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];

/** Расстояние между тонами по кругу, 0..180. */
export function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

const inGamut = (c: Oklab): boolean => oklabToLinear(c).every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** Цвет в охвате sRGB: тон и L остаются, хрома уменьшается, пока цвет не поместится. */
export function toGamut(c: Oklab): Oklab {
  if (inGamut(c)) return c;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut([c[0], c[1] * mid, c[2] * mid])) lo = mid;
    else hi = mid;
  }
  return [c[0], c[1] * lo, c[2] * lo];
}

/** Цвет роли: заданная L, хрома × mul в границах min..max; серый — без хромы. Тон сохраняется. */
export function normalize(c: Oklab, role: { l: number; mul: number; min: number; max: number }, gray = false): Oklab {
  const ch = chroma(c);
  if (gray || ch < 1e-6) return [role.l, 0, 0];
  const k = Math.min(role.max, Math.max(role.min, ch * role.mul)) / ch;
  return toGamut([role.l, c[1] * k, c[2] * k]);
}

const round = (v: number, digits: number) => {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
};

/** Строка `oklch()`; значения округлены, чтобы близкие цвета давали одну строку и не будили запись в DOM. */
export function css(c: Oklab, alpha?: number): string {
  const ch = round(chroma(c), 3);
  const body = `${round(c[0], 3)} ${ch} ${ch === 0 ? 0 : round(hue(c), 1)}`;
  return alpha === undefined ? `oklch(${body})` : `oklch(${body} / ${round(alpha, 3)})`;
}

/** Столбик штрихкода: L 0.72, хрома доминирующего в 0.05..0.18; серый кадр — нейтральный. */
export const barColor = (fc: FrameColor): string => css(normalize(fc.dominant, CFG.roles.bar, fc.gray));

/** Белый акцент — значение токена `--accent` по умолчанию. */
const ACCENT_WHITE = 'oklch(0.93 0 0)';

/** Акцент кадра: L 0.80, хрома цвета палитры с тоном акцента в 0.10..0.18; без тона — белый. */
export function accentColor(fc: FrameColor): string {
  const h = fc.accentHue;
  if (h === null) return ACCENT_WHITE;
  // палитра из анализа содержит цвет ровно этого тона; собранный вручную FrameColor — средняя хрома роли
  return css(normalize(fc.palette.find((c) => hue(c) === h) ?? fromLch(0.8, 0.14, h), CFG.roles.accent));
}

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
