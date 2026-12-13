import { describe, expect, it } from 'vitest';
import { crop, downscale, toGray } from './image.ts';
import type { Gray } from './image.ts';
import { KERNEL, laplacianVariance, ssim } from './ssim.ts';
import { DEFAULT_THRESHOLDS, TILE_SIZE, encodeAad, encodePng, encryptFrame, hexToBytes, sha256, verifyFrame } from './index.ts';
import type { RgbaImage } from './index.ts';

const g = (width: number, height: number, f: (x: number, y: number) => number): Gray => {
  const data = new Float64Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = f(x, y);
  return { width, height, data };
};
const hash = (x: number, y: number, seed: number) => {
  let h = (Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2147483647)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const rgba = (w: number, h: number, f: (x: number, y: number) => number): RgbaImage => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = f(x, y), o = 4 * (y * w + x);
      data.set([v, v, v, 255], o);
    }
  return { width: w, height: h, data };
};

describe('SSIM', () => {
  it('ядро Гаусса нормировано', () => {
    expect(KERNEL.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 14);
  });
  it('одинаковые изображения → 1', () => {
    const a = g(40, 30, (x, y) => hash(x, y, 1) * 255);
    expect(ssim(a, a)).toBe(1);
  });
  it('константы 100 и 50 на окне 11×11: ручной расчёт', () => {
    const C1 = (0.01 * 255) ** 2;
    const want = (2 * 100 * 50 + C1) / (100 * 100 + 50 * 50 + C1);
    expect(ssim(g(11, 11, () => 100), g(11, 11, () => 50))).toBeCloseTo(want, 12);
  });
  it('единственный яркий пиксель в центре, b = a/2: ручной расчёт', () => {
    const e = [-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5].map((i) => Math.exp(-(i * i) / 4.5));
    const w0 = (1 / e.reduce((s, v) => s + v, 0)) ** 2; // вес центра окна
    const C1 = (0.01 * 255) ** 2, C2 = (0.03 * 255) ** 2;
    const ma = 255 * w0, va = 255 * 255 * w0 - ma * ma;
    const want = ((ma * ma + C1) / (1.25 * ma * ma + C1)) * ((va + C2) / (1.25 * va + C2));
    const a = g(11, 11, (x, y) => (x === 5 && y === 5 ? 255 : 0));
    const b = g(11, 11, (x, y) => (x === 5 && y === 5 ? 127.5 : 0));
    expect(ssim(a, b)).toBeCloseTo(want, 12);
  });
  it('слишком маленькое или разного размера → 0', () => {
    expect(ssim(g(10, 10, () => 1), g(10, 10, () => 1))).toBe(0);
    expect(ssim(g(11, 11, () => 1), g(12, 11, () => 1))).toBe(0);
  });
});

describe('image', () => {
  it('серый BT.601', () => {
    const img = { width: 1, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255]) };
    expect(toGray(img).data[0]).toBeCloseTo(0.299 * 255, 12);
  });
  it('даунскейл: дробные веса (3→2) и среднее по площади', () => {
    const d = downscale(g(3, 1, (x) => [0, 30, 60][x]!), 2, 1).data;
    // пиксель0 = [0,1.5): 0·1 + 30·0.5 над 1.5; пиксель1 = [1.5,3): 30·0.5 + 60 над 1.5
    expect([...d]).toEqual([(0 + 15) / 1.5, (15 + 60) / 1.5].map((v) => expect.closeTo(v, 12)));
    const q = downscale(g(4, 4, (x, y) => x + 10 * y), 2, 2).data;
    expect([...q]).toEqual([5.5, 7.5, 25.5, 27.5]);
  });
  it('кроп', () => {
    const c = crop(g(8, 8, (x, y) => x + 10 * y), 2, 3, 2);
    expect([...c.data]).toEqual([32, 33, 42, 43]);
  });
  it('лапласиан: плоский 0, шахматка > 0', () => {
    expect(laplacianVariance(g(8, 8, () => 7))).toBe(0);
    expect(laplacianVariance(g(8, 8, (x, y) => ((x + y) & 1) * 255))).toBeGreaterThan(1000);
  });
});

// Синтетика: «истина» = гладкая сцена + блоки 4×4 + пиксельная детализация.
const truth = (seed: number) => (x: number, y: number) =>
  Math.min(255, Math.max(0, 110 + 60 * Math.sin((x + seed * 31) / 23) * Math.cos((y + seed * 17) / 19) + 60 * (hash(x >> 4, y >> 4, seed) - 0.5) + 60 * (hash(x, y, seed + 99) - 0.5)));
const W = 512, H = 288, RW = 128, RH = 72, TX = 100, TY = 40;
const T = truth(1);

async function mk(frame: RgbaImage, ref: RgbaImage, tile: RgbaImage, extra: Partial<Parameters<typeof verifyFrame>[0]> = {}) {
  const aad = encodeAad('job_1', 0, '0xabc');
  const { key, nonce, ct } = await encryptFrame(await encodePng(frame), aad);
  return {
    ct, nonce, aad, preimage: key, payment_hash: await sha256(hexToBytes(key)),
    ref_png: await encodePng(ref), tile_png: await encodePng(tile), x: TX, y: TY, ...extra,
  };
}
const refOf = (f: RgbaImage) => {
  const d = downscale(toGray(f), RW, RH).data;
  return rgba(RW, RH, (x, y) => d[y * RW + x]!);
};
const tileOf = (f: RgbaImage) => {
  const c = crop(toGray(f), TX, TY, TILE_SIZE);
  return rgba(TILE_SIZE, TILE_SIZE, (x, y) => c.data[y * TILE_SIZE + x]!);
};
const honest = rgba(W, H, T);
// «4 spp»: ref усреднён, тайл — тот же участок, но с сильным шумом; кадр воркера — чистый
const noisy = (f: (x: number, y: number) => number, a: number) => (x: number, y: number) => Math.min(255, Math.max(0, f(x, y) + a * (hash(x, y, 7) - 0.5)));

describe('verifyFrame уровни 1–2', () => {
  it('честный кадр → PASS, ssim > 0.95', async () => {
    const r = await verifyFrame(await mk(honest, refOf(honest), tileOf(honest)));
    expect(r.verdict).toBe('PASS');
    expect(r.ssim).toBeGreaterThan(0.95);
    expect(r.tile_score).toBeGreaterThan(0.95);
    expect(r.laplace_ratio).toBeCloseTo(1, 6);
    expect(r.png).toEqual(await encodePng(honest));
  });
  it('эталон/тайл с 4-spp шумом, кадр честный → PASS', async () => {
    const ref = refOf(rgba(W, H, noisy(T, 40)));
    const r = await verifyFrame(await mk(honest, ref, tileOf(honest)));
    expect(r.verdict).toBe('PASS');
  });
  it('чёрный, шум, другой кадр, сдвинутый → SSIM_FAIL', async () => {
    const ref = refOf(honest), tile = tileOf(honest);
    for (const [name, f] of [
      ['чёрный', () => 0],
      ['шум', (x: number, y: number) => hash(x, y, 5) * 255],
      ['другая сцена', truth(2)],
      ['сдвиг', (x: number, y: number) => T(x + 40, y + 25)],
    ] as const) {
      const r = await verifyFrame(await mk(rgba(W, H, f), ref, tile));
      expect(r.verdict, name).toBe('SSIM_FAIL');
      expect(r.ssim, name).toBeLessThan(DEFAULT_THRESHOLDS.ssim_min);
      expect(r.tile_score).toBeNull();
    }
  });
  it('кадр 8× вниз и обратно → TILE_FAIL при ssim ≥ ssim_min', async () => {
    const small = downscale(toGray(honest), W / 8, H / 8);
    const blurry = rgba(W, H, (x, y) => small.data[(y >> 3) * small.width + (x >> 3)]!);
    const r = await verifyFrame(await mk(blurry, refOf(honest), tileOf(honest)));
    expect(r.ssim).toBeGreaterThanOrEqual(DEFAULT_THRESHOLDS.ssim_min);
    expect(r.verdict).toBe('TILE_FAIL');
  });
  it('зашумлённый кадр (4 spp) → TILE_FAIL', async () => {
    const f = rgba(W, H, noisy(T, 160));
    const r = await verifyFrame(await mk(f, refOf(honest), tileOf(honest)));
    expect(r.ssim).toBeGreaterThanOrEqual(DEFAULT_THRESHOLDS.ssim_min);
    expect(r.verdict).toBe('TILE_FAIL');
  });
  it('пороги из input.thresholds', async () => {
    const m = await mk(honest, refOf(honest), tileOf(honest));
    const r = await verifyFrame({ ...m, thresholds: { ssim_min: 1.1, tile_ssim_min: 0, laplace_ratio_min: 0 } });
    expect(r.verdict).toBe('SSIM_FAIL');
  });
  it('битые PNG и вход вне границ → вердикт без исключений', async () => {
    const m = await mk(honest, refOf(honest), tileOf(honest));
    const junk = Uint8Array.of(1, 2, 3);
    expect(await verifyFrame({ ...m, ref_png: junk })).toMatchObject({ verdict: 'SSIM_FAIL', ssim: 0 });
    expect(await verifyFrame({ ...m, tile_png: junk })).toMatchObject({ verdict: 'TILE_FAIL' });
    for (const [x, y] of [[-1, 0], [0, -1], [W - TILE_SIZE + 1, 0], [0, H], [0.5, 0], [NaN, 0]] as [number, number][])
      expect(await verifyFrame({ ...m, x, y }), `${x},${y}`).toMatchObject({ verdict: 'TILE_FAIL' });
    // эталон больше кадра
    const big = await encodePng(rgba(W + 1, H, T));
    expect(await verifyFrame({ ...m, ref_png: big })).toMatchObject({ verdict: 'SSIM_FAIL', ssim: 0 });
    // тайл не 64×64
    const t32 = await encodePng(rgba(32, 32, T));
    expect((await verifyFrame({ ...m, tile_png: t32 })).verdict).toBe('TILE_FAIL');
  });
  it('кадр не PNG (после расшифровки) → SSIM_FAIL ssim 0', async () => {
    const aad = encodeAad('job_1', 0, '0xabc');
    const { key, nonce, ct } = await encryptFrame(Uint8Array.of(9, 9, 9), aad);
    const base = await mk(honest, refOf(honest), tileOf(honest));
    const r = await verifyFrame({ ...base, ct, nonce, preimage: key, payment_hash: await sha256(hexToBytes(key)) });
    expect(r).toMatchObject({ verdict: 'SSIM_FAIL', ssim: 0, tile_score: null });
    expect(r.png).toEqual(Uint8Array.of(9, 9, 9));
  });
  it('время на 960×540 и 384×216 (печать)', async () => {
    for (const [w, h] of [[960, 540], [384, 216]] as const) {
      const f = rgba(w, h, truth(3));
      const m = await mk(f, refOf(f), tileOf(f));
      await verifyFrame(m); // прогрев
      const ms = (await verifyFrame(m)).verify_ms;
      const r = await verifyFrame(m);
      console.log(`verifyFrame ${w}x${h}: ${ms.toFixed(1)} мс, ${r.verify_ms.toFixed(1)} мс, ${r.verdict}`);
      expect(r.verdict).toBe('PASS');
    }
  });
});
