import { crc32 } from 'node:zlib';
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
  it('альфа: 255 — прежнее выражение побитно, иначе умножение на alpha/255', () => {
    const l = 0.299 * 10 + 0.587 * 200 + 0.114 * 77;
    expect(toGray({ width: 1, height: 1, data: new Uint8ClampedArray([10, 200, 77, 255]) }).data[0]).toBe(l);
    expect(toGray({ width: 1, height: 1, data: new Uint8ClampedArray([10, 200, 77, 0]) }).data[0]).toBe(0);
    expect(toGray({ width: 1, height: 1, data: new Uint8ClampedArray([10, 200, 77, 51]) }).data[0]).toBe((l * 51) / 255);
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
// шум «4 spp» — на эталоне; тайл и кадр воркера — чистые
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
  it('прозрачный кадр с честным RGB → SSIM_FAIL', async () => {
    const clear = { ...honest, data: honest.data.map((v, i) => (i % 4 === 3 ? 0 : v)) };
    const r = await verifyFrame(await mk(clear, refOf(honest), tileOf(honest)));
    expect(r.verdict).toBe('SSIM_FAIL');
  });
  it('эталон зашумлён, тайл чистый, кадр честный → PASS', async () => {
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
  it('зашифрованный APNG-кадр (acTL после IHDR) → SSIM_FAIL, ssim 0', async () => {
    const png = await encodePng(honest);
    const td = Uint8Array.from([97, 99, 84, 76, 0, 0, 0, 1, 0, 0, 0, 0]); // 'acTL' + 1 кадр, 0 повторов
    const ac = new Uint8Array(20);
    new DataView(ac.buffer).setUint32(0, 8);
    ac.set(td, 4);
    new DataView(ac.buffer).setUint32(16, crc32(td));
    const apng = Uint8Array.from([...png.subarray(0, 33), ...ac, ...png.subarray(33)]);
    const aad = encodeAad('job_1', 0, '0xabc');
    const { key, nonce, ct } = await encryptFrame(apng, aad);
    const m = await mk(honest, refOf(honest), tileOf(honest));
    const r = await verifyFrame({ ...m, ct, nonce, aad, preimage: key, payment_hash: await sha256(hexToBytes(key)) });
    expect(r.verdict).toBe('SSIM_FAIL');
    expect(r.ssim).toBe(0);
  });
  it('пороги из input.thresholds', async () => {
    const m = await mk(honest, refOf(honest), tileOf(honest));
    const r = await verifyFrame({ ...m, thresholds: { ssim_min: 1.1, tile_ssim_min: 0, laplace_ratio_min: 0 } });
    expect(r.verdict).toBe('SSIM_FAIL');
  });
  it('негодный эталон — исключение (баг coordinator-а), не вердикт', async () => {
    const m = await mk(honest, refOf(honest), tileOf(honest));
    const junk = Uint8Array.of(1, 2, 3);
    await expect(verifyFrame({ ...m, ref_png: junk })).rejects.toThrow(Error);
    await expect(verifyFrame({ ...m, tile_png: junk })).rejects.toThrow(Error);
    await expect(verifyFrame({ ...m, tile_png: await encodePng(rgba(32, 32, T)) })).rejects.toThrow(/тайл/);
    await expect(verifyFrame({ ...m, ref_png: await encodePng(rgba(100, 56, T)) })).rejects.toThrow(/ширина эталона/);
    for (const [x, y] of [[-1, 0], [0, -1], [0.5, 0], [0, 1.5], [NaN, 0]] as [number, number][])
      await expect(verifyFrame({ ...m, x, y }), `${x},${y}`).rejects.toThrow(/целые/);
  });
  it('тайл за пределами кадра → TILE_FAIL; эталон больше кадра → SSIM_FAIL', async () => {
    const m = await mk(honest, refOf(honest), tileOf(honest));
    for (const [x, y] of [[W - TILE_SIZE + 1, 0], [0, H], [0, H - TILE_SIZE + 1]] as [number, number][])
      expect(await verifyFrame({ ...m, x, y }), `${x},${y}`).toMatchObject({ verdict: 'TILE_FAIL' });
    const small = rgba(RW - 8, 40, T); // кадр меньше эталона
    expect(await verifyFrame(await mk(small, refOf(honest), tileOf(honest)))).toMatchObject({ verdict: 'SSIM_FAIL', ssim: 0 });
  });
  it('не-hex preimage и payment_hash → HASH_MISMATCH без исключения', async () => {
    const m = await mk(honest, refOf(honest), tileOf(honest));
    for (const preimage of ['zz', '0x12', '', '0xgg'] as never[]) expect((await verifyFrame({ ...m, preimage })).verdict).toBe('HASH_MISMATCH');
    expect((await verifyFrame({ ...m, payment_hash: 'не hex' as never })).verdict).toBe('HASH_MISMATCH');
  });
  it('кадр больше MAX_FRAME_PIXELS → SSIM_FAIL ssim 0', async () => {
    const big = rgba(1921, 1081, () => 0); // 2 076 601 > 1920×1080
    const m = await mk(big, refOf(honest), tileOf(honest));
    expect(await verifyFrame(m)).toMatchObject({ verdict: 'SSIM_FAIL', ssim: 0 });
  });
  it('метрики честных кадров не изменились после рефакторинга (до 1e-12)', async () => {
    // значения сняты до правки на прежнем коде: яркость целым серым кадром, дисперсия E[v²]−E[v]²
    const cases = [
      [512, 288, 1, 100, 40, 0, 0.9907219052602949, 0.9904588018004773, 14.055169151714802],
      [960, 540, 3, 333, 77, 0, 0.9855750526659992, 0.9894620842187071, 13.87261903454601],
      [384, 216, 2, 5, 150, 30, 0.9930720582887794, 0.9838745786027102, 23.007097538822762],
      [500, 281, 4, 10, 20, 60, 0.9920001742776796, 0.9893323283452526, 15.861457553391991],
    ] as const;
    for (const [w, h, seed, x, y, noise, ssimV, tileV, lapV] of cases) {
      const T2 = truth(seed);
      const col = (f: (x: number, y: number) => number, cw: number = w, ch: number = h) => {
        const data = new Uint8ClampedArray(cw * ch * 4);
        for (let py = 0; py < ch; py++) for (let px = 0; px < cw; px++) { const v = f(px, py); data.set([v, 255 - v / 2, v * 0.3, 255], 4 * (py * cw + px)); }
        return { width: cw, height: ch, data };
      };
      const frame = col((px, py) => Math.min(255, Math.max(0, T2(px, py) + noise * (hash(px, py, 7) - 0.5))));
      const clean = col(T2);
      const rh = Math.round((128 * h) / w);
      const d = downscale(toGray(clean), 128, rh).data, c = crop(toGray(clean), x, y, TILE_SIZE);
      const ref = col((px, py) => d[py * 128 + px]!, 128, rh), tile = col((px, py) => c.data[py * 64 + px]!, 64, 64);
      const m = await mk(frame, ref, tile, { x, y });
      const r = await verifyFrame(m);
      expect(r.verdict).toBe('PASS');
      expect(Math.abs(r.ssim! - ssimV)).toBeLessThan(1e-12);
      expect(Math.abs(r.tile_score! - tileV)).toBeLessThan(1e-12);
      expect(Math.abs(r.laplace_ratio! - lapV)).toBeLessThan(1e-12);
    }
  });
  it('кадр не PNG (после расшифровки) → SSIM_FAIL ssim 0', async () => {
    const aad = encodeAad('job_1', 0, '0xabc');
    const { key, nonce, ct } = await encryptFrame(Uint8Array.of(9, 9, 9), aad);
    const base = await mk(honest, refOf(honest), tileOf(honest));
    const r = await verifyFrame({ ...base, ct, nonce, preimage: key, payment_hash: await sha256(hexToBytes(key)) });
    expect(r).toMatchObject({ verdict: 'SSIM_FAIL', ssim: 0, tile_score: null });
    expect(r.png).toEqual(Uint8Array.of(9, 9, 9));
  });
  it('кадр с довеском после IEND → SSIM_FAIL ssim 0; ref_png с довеском → throw', async () => {
    const png = await encodePng(honest);
    const aad = encodeAad('job_1', 0, '0xabc');
    const { key, nonce, ct } = await encryptFrame(Buffer.concat([png, png]), aad);
    const base = await mk(honest, refOf(honest), tileOf(honest));
    const r = await verifyFrame({ ...base, ct, nonce, preimage: key, payment_hash: await sha256(hexToBytes(key)) });
    expect(r).toMatchObject({ verdict: 'SSIM_FAIL', ssim: 0, tile_score: null });
    const ref = await encodePng(refOf(honest));
    await expect(verifyFrame({ ...base, ref_png: Buffer.concat([ref, Uint8Array.of(0)]) })).rejects.toThrow();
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
