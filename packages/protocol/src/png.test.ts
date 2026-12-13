import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodePng, encodePng } from './index.ts';

const SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const crcT = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b: number[]) => (b.reduce((c, x) => crcT[(c ^ x) & 255]! ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
const u32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const chunk = (t: string, body: number[]) => {
  const td = [...t].map((c) => c.charCodeAt(0)).concat(body);
  return [...u32(body.length), ...td, ...u32(crc(td))];
};
const ihdr = (w: number, h: number, depth: number, color: number, il = 0) =>
  chunk('IHDR', [...u32(w), ...u32(h), depth, color, 0, 0, il]);
const build = (w: number, h: number, depth: number, color: number, raw: number[], il = 0) =>
  new Uint8Array([...SIG, ...ihdr(w, h, depth, color, il), ...chunk('IDAT', [...deflateSync(Uint8Array.from(raw))]), ...chunk('IEND', [])]);

describe('png', () => {
  it('encode→decode туда-обратно побайтно', async () => {
    const data = new Uint8ClampedArray(5 * 3 * 4).map((_, i) => (i * 37) & 255);
    const img = await decodePng(await encodePng({ width: 5, height: 3, data }));
    expect(img.width).toBe(5);
    expect(img.height).toBe(3);
    expect([...img.data]).toEqual([...data]);
  });

  it('PNG от node:zlib с большим кадром', async () => {
    const w = 64, h = 32;
    const raw: number[] = [];
    for (let y = 0; y < h; y++) {
      raw.push(0);
      for (let x = 0; x < w; x++) raw.push(x, y, x ^ y, 255);
    }
    const img = await decodePng(build(w, h, 8, 6, raw));
    expect([...img.data.subarray(4 * (w * 5 + 7), 4 * (w * 5 + 7) + 4)]).toEqual([7, 5, 2, 255]);
  });

  it('цвета 0/2/4/6, глубины 8/16', async () => {
    // 1 пиксель; 16 бит → старший байт
    expect([...(await decodePng(build(1, 1, 8, 0, [0, 9]))).data]).toEqual([9, 9, 9, 255]);
    expect([...(await decodePng(build(1, 1, 8, 2, [0, 1, 2, 3]))).data]).toEqual([1, 2, 3, 255]);
    expect([...(await decodePng(build(1, 1, 8, 4, [0, 9, 7]))).data]).toEqual([9, 9, 9, 7]);
    expect([...(await decodePng(build(1, 1, 8, 6, [0, 1, 2, 3, 4]))).data]).toEqual([1, 2, 3, 4]);
    expect([...(await decodePng(build(1, 1, 16, 0, [0, 0xab, 0xcd]))).data]).toEqual([0xab, 0xab, 0xab, 255]);
    expect([...(await decodePng(build(1, 1, 16, 2, [0, 1, 9, 2, 9, 3, 9]))).data]).toEqual([1, 2, 3, 255]);
    expect([...(await decodePng(build(1, 1, 16, 4, [0, 5, 0, 6, 0]))).data]).toEqual([5, 5, 5, 6]);
    expect([...(await decodePng(build(1, 1, 16, 6, [0, 1, 0, 2, 0, 3, 0, 4, 0]))).data]).toEqual([1, 2, 3, 4]);
  });

  it('каждый фильтр 0–4 на 2x2 RGB', async () => {
    // целевые пиксели: строка0 = (10,20,30)(40,50,60); строка1 = (70,80,90)(100,110,120)
    const r0 = [10, 20, 30, 40, 50, 60];
    const r1 = [70, 80, 90, 100, 110, 120];
    const paeth = (a: number, b: number, c: number) => {
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };
    const pred = (f: number, row: number[], prev: number[], i: number) => {
      const a = i >= 3 ? row[i - 3]! : 0, b = prev[i] ?? 0, c = i >= 3 ? (prev[i - 3] ?? 0) : 0;
      return [0, a, b, (a + b) >> 1, paeth(a, b, c)][f]!;
    };
    const enc = (f: number, row: number[], prev: number[]) => [f, ...row.map((v, i) => (v - pred(f, row, prev, i)) & 255)];
    const zero = [0, 0, 0, 0, 0, 0];
    for (let f = 0; f <= 4; f++) {
      const img = await decodePng(build(2, 2, 8, 2, [...enc(f, r0, zero), ...enc(f, r1, r0)]));
      const rgb = [...img.data].filter((_, i) => i % 4 !== 3);
      expect(rgb, `filter ${f}`).toEqual([...r0, ...r1]);
    }
  });

  it('битые и неподдержанные данные → throw', async () => {
    const ok = build(1, 1, 8, 2, [0, 1, 2, 3]);
    await expect(decodePng(new Uint8Array([1, 2, 3]))).rejects.toThrow();
    await expect(decodePng(new Uint8Array([...SIG, ...chunk('IEND', [])]))).rejects.toThrow(/IHDR/);
    await expect(decodePng(ok.subarray(0, ok.length - 20))).rejects.toThrow(); // обрезан IDAT
    await expect(decodePng(build(1, 1, 8, 2, [0, 1, 2, 3], 1))).rejects.toThrow(/interlace/);
    await expect(decodePng(build(1, 1, 8, 3, [0, 0]))).rejects.toThrow(/цвет/); // palette
    await expect(decodePng(build(1, 1, 4, 0, [0, 0]))).rejects.toThrow(/глубина/);
    await expect(decodePng(build(1, 1, 8, 2, [0, 1, 2]))).rejects.toThrow(); // IDAT короче
    await expect(decodePng(build(1, 1, 8, 2, [0, 1, 2, 3, 4, 5]))).rejects.toThrow(); // длиннее
    await expect(decodePng(build(1, 1, 8, 2, [9, 1, 2, 3]))).rejects.toThrow(/фильтр/);
    await expect(decodePng(build(8193, 1, 8, 0, [0]))).rejects.toThrow(/размер/);
  });
});
