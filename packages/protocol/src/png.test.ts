import { crc32, deflateSync } from 'node:zlib';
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
  it('encode→decode round-trips byte for byte', async () => {
    const data = new Uint8ClampedArray(5 * 3 * 4).map((_, i) => (i & 3) === 3 ? 255 : (i * 37) & 255);
    const img = await decodePng(await encodePng({ width: 5, height: 3, data }));
    expect(img.width).toBe(5);
    expect(img.height).toBe(3);
    expect([...img.data]).toEqual([...data]);
  });

  it('PNG from node:zlib with a large frame', async () => {
    const w = 64, h = 32;
    const raw: number[] = [];
    for (let y = 0; y < h; y++) {
      raw.push(0);
      for (let x = 0; x < w; x++) raw.push(x, y, x ^ y, 255);
    }
    const img = await decodePng(build(w, h, 8, 6, raw));
    expect([...img.data.subarray(4 * (w * 5 + 7), 4 * (w * 5 + 7) + 4)]).toEqual([7, 5, 2, 255]);
  });

  it('color types 0/2/4/6, bit depths 8/16', async () => {
    // 1 pixel; 16 bit → high byte
    expect([...(await decodePng(build(1, 1, 8, 0, [0, 9]))).data]).toEqual([9, 9, 9, 255]);
    expect([...(await decodePng(build(1, 1, 8, 2, [0, 1, 2, 3]))).data]).toEqual([1, 2, 3, 255]);
    expect([...(await decodePng(build(1, 1, 8, 4, [0, 9, 255]))).data]).toEqual([9, 9, 9, 255]);
    expect([...(await decodePng(build(1, 1, 8, 6, [0, 1, 2, 3, 255]))).data]).toEqual([1, 2, 3, 255]);
    expect([...(await decodePng(build(1, 1, 16, 0, [0, 0xab, 0xcd]))).data]).toEqual([0xab, 0xab, 0xab, 255]);
    expect([...(await decodePng(build(1, 1, 16, 2, [0, 1, 9, 2, 9, 3, 9]))).data]).toEqual([1, 2, 3, 255]);
    expect([...(await decodePng(build(1, 1, 16, 4, [0, 5, 0, 255, 255]))).data]).toEqual([5, 5, 5, 255]);
    expect([...(await decodePng(build(1, 1, 16, 6, [0, 1, 0, 2, 0, 3, 0, 255, 255]))).data]).toEqual([1, 2, 3, 255]);
  });

  it('each filter 0–4 on 2x2 RGB', async () => {
    // target pixels: row0 = (10,20,30)(40,50,60); row1 = (70,80,90)(100,110,120)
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

  it('corrupt and unsupported data → throw', async () => {
    const ok = build(1, 1, 8, 2, [0, 1, 2, 3]);
    await expect(decodePng(new Uint8Array([1, 2, 3]))).rejects.toThrow();
    await expect(decodePng(new Uint8Array([...SIG, ...chunk('IEND', [])]))).rejects.toThrow(/IHDR/);
    await expect(decodePng(ok.subarray(0, ok.length - 20))).rejects.toThrow(); // IDAT truncated
    await expect(decodePng(build(1, 1, 8, 2, [0, 1, 2, 3], 1))).rejects.toThrow(/interlace/);
    await expect(decodePng(build(1, 1, 8, 3, [0, 0]))).rejects.toThrow(/color type/); // palette
    await expect(decodePng(build(1, 1, 4, 0, [0, 0]))).rejects.toThrow(/bit depth/);
    await expect(decodePng(build(1, 1, 8, 2, [0, 1, 2]))).rejects.toThrow(); // IDAT too short
    await expect(decodePng(build(1, 1, 8, 2, [0, 1, 2, 3, 4, 5]))).rejects.toThrow(); // too long
    await expect(decodePng(build(1, 1, 8, 2, [9, 1, 2, 3]))).rejects.toThrow(/filter/);
    await expect(decodePng(build(8193, 1, 8, 0, [0]))).rejects.toThrow(/size/);
  });

  it('Paeth picks c (pa == pb > pc)', async () => {
    // gray 2x2: row0 = 50,100 (filter 0); row1 filter 4: (0,0) → b; (1,1): a=0, b=100, c=50 → p=50, predicts c
    const raw = [0, 50, 100, 4, (0 - 50) & 255, (77 - 50) & 255];
    const img = await decodePng(build(2, 2, 8, 0, raw));
    expect([...img.data].filter((_, i) => i % 4 === 0)).toEqual([50, 100, 0, 77]);
  });

  it('encodePng: every chunk CRC matches zlib.crc32', async () => {
    const png = await encodePng({ width: 3, height: 2, data: new Uint8ClampedArray(24).map((_, i) => i * 9) });
    const dv = new DataView(png.buffer, png.byteOffset);
    const types: string[] = [];
    for (let p = 8; p < png.length; ) {
      const len = dv.getUint32(p);
      types.push(String.fromCharCode(...png.subarray(p + 4, p + 8)));
      expect(dv.getUint32(p + 8 + len), types.at(-1)).toBe(crc32(png.subarray(p + 4, p + 8 + len)));
      p += 12 + len;
    }
    expect(types).toEqual(['IHDR', 'IDAT', 'IEND']);
  });

  it('IHDR over the pixel limit → rejected before IDAT is inflated', async () => {
    // IDAT is garbage, not zlib: had it been inflated, the error would be about IDAT, not the size
    const bad = (w: number, h: number) =>
      new Uint8Array([...SIG, ...ihdr(w, h, 8, 6), ...chunk('IDAT', [1, 2, 3, 4]), ...chunk('IEND', [])]);
    await expect(decodePng(bad(8192, 8192))).rejects.toThrow(/limit of/);
    await expect(decodePng(bad(1921, 1081))).rejects.toThrow(/limit of/);
    await expect(decodePng(bad(1920, 1080))).rejects.toThrow(/IDAT/); // exactly the limit gets through to inflation
    await expect(decodePng(bad(10, 10), 99)).rejects.toThrow(/limit of/); // custom maxPixels
  });

  it('encodePng: invalid size or data length → throw', async () => {
    const d = (n: number) => new Uint8ClampedArray(n);
    await expect(encodePng({ width: 0, height: 1, data: d(0) })).rejects.toThrow();
    await expect(encodePng({ width: 1, height: 0, data: d(0) })).rejects.toThrow();
    await expect(encodePng({ width: 1.5, height: 2, data: d(12) })).rejects.toThrow();
    await expect(encodePng({ width: -1, height: -1, data: d(4) })).rejects.toThrow();
    await expect(encodePng({ width: 8193, height: 1, data: d(8193 * 4) })).rejects.toThrow();
    await expect(encodePng({ width: NaN, height: 1, data: d(4) })).rejects.toThrow();
    await expect(encodePng({ width: 2, height: 2, data: d(15) })).rejects.toThrow();
  });
  it('strict parsing: trailing data after IEND, second IHDR, first chunk not IHDR, truncated chunk → throw', async () => {
    const img = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) };
    const good = await encodePng(img);
    const cat = (...p: Iterable<number>[]) => Uint8Array.from(p.flatMap((a) => [...a]));
    await expect(decodePng(good)).resolves.toMatchObject({ width: 2, height: 2 });
    await expect(decodePng(cat(good, good))).rejects.toThrow('after IEND');
    await expect(decodePng(cat(good, [0]))).rejects.toThrow('after IEND');
    const body = [...good.subarray(8)];
    const idatIend = body.slice(25); // everything after IHDR (8+13+4 bytes)
    await expect(decodePng(cat(SIG, ihdr(1, 1, 8, 6), ihdr(2, 2, 8, 6), idatIend))).rejects.toThrow('second IHDR');
    await expect(decodePng(cat(SIG, chunk('tEXt', [65]), body))).rejects.toThrow('not IHDR');
    await expect(decodePng(good.subarray(0, good.length - 6))).rejects.toThrow();
  });

  it('IHDR: compression and filter method must be 0', async () => {
    const good = build(1, 1, 8, 2, [0, 1, 2, 3]);
    for (const at of [8 + 8 + 10, 8 + 8 + 11]) {
      const bad = good.slice();
      bad[at] = 1;
      // recompute the IHDR CRC so that this exact check fires
      const c = crc([...bad.subarray(12, 29)]);
      new DataView(bad.buffer).setUint32(29, c);
      await expect(decodePng(bad)).rejects.toThrow('method');
    }
  });

  it('transparency is rejected (color types 4 and 6, 8 and 16 bit, full alpha sample)', async () => {
    const no = (b: Uint8Array) => expect(decodePng(b)).rejects.toThrow('transparency not accepted');
    await no(build(2, 1, 8, 6, [0, 1, 2, 3, 255, 4, 5, 6, 254]));
    await no(build(1, 1, 16, 6, [0, 1, 0, 2, 0, 3, 0, 0xff, 0xfe])); // high byte 255, low byte not
    await no(build(1, 1, 16, 6, [0, 1, 0, 2, 0, 3, 0, 0xfe, 0xff])); // low byte 255, high byte not
    await no(build(2, 1, 8, 4, [0, 9, 255, 9, 0]));
    await no(build(1, 1, 16, 4, [0, 9, 9, 0xff, 0xfe]));
  });

  it('opaque RGBA decodes to the same pixels as the RGB version', async () => {
    await expect(decodePng(build(1, 1, 16, 6, [0, 1, 0, 2, 0, 3, 0, 0xff, 0xff]))).resolves.toMatchObject({ width: 1 });
    const a = await decodePng(build(2, 1, 8, 6, [0, 1, 2, 3, 255, 4, 5, 6, 255]));
    const b = await decodePng(build(2, 1, 8, 2, [0, 1, 2, 3, 4, 5, 6]));
    expect([...a.data]).toEqual([...b.data]);
  });

  it('every chunk CRC is checked', async () => {
    const good = await encodePng({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) });
    // chunks: IHDR [8, 33), IDAT [33, len-12), IEND [len-12, len); corrupt the last CRC byte
    for (const [name, end] of [['IHDR', 33], ['IDAT', good.length - 12], ['IEND', good.length]] as const) {
      const bad = good.slice();
      bad[end - 1]! ^= 1;
      await expect(decodePng(bad), name).rejects.toThrow(`CRC mismatch in chunk ${name}`);
    }
  });

  it('chunk allowlist, consecutive IDATs, empty IEND (ADR-0009)', async () => {
    const good = await encodePng({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) });
    const cat = (...p: Iterable<number>[]) => Uint8Array.from(p.flatMap((a) => [...a]));
    const head = [...good.subarray(0, 33)]; // signature + IHDR
    const idat = [...good.subarray(33, good.length - 12)];
    const iend = chunk('IEND', []);
    const none = [0, 0, 0, 0];
    for (const t of ['acTL', 'fcTL', 'fdAT', 'gAMA', 'cHRM', 'iCCP', 'sRGB', 'sBIT', 'bKGD', 'abCD']) {
      await expect(decodePng(cat(head, chunk(t, none), idat, iend)), t).rejects.toThrow(t);
    }
    // chunks an honest worker strips (stripPng) throw as well
    for (const t of ['eXIf', 'oFFs', 'pHYs', 'tEXt', 'zTXt', 'iTXt', 'tIME']) {
      await expect(decodePng(cat(head, chunk(t, none), idat, iend)), t).rejects.toThrow(t);
      await expect(decodePng(cat(head, idat, chunk(t, none), iend)), t).rejects.toThrow(t);
    }
    // PLTE and tRNS are rejected (Chromium applies tRNS even to color types 0/2)
    for (const t of ['PLTE', 'tRNS']) await expect(decodePng(cat(head, chunk(t, none), idat, iend)), t).rejects.toThrow(t);
    const g0 = build(1, 1, 8, 0, [0, 9]), g2 = build(1, 1, 8, 2, [0, 1, 2, 3]);
    for (const g of [g0, g2]) await expect(decodePng(cat(g.subarray(0, 33), chunk('tRNS', [0, 9, 0, 9, 0, 9]), g.subarray(33)))).rejects.toThrow('tRNS');
    // full APNG
    await expect(decodePng(cat(head, chunk('acTL', none), chunk('fcTL', none), idat, chunk('fdAT', none), iend))).rejects.toThrow('acTL');
    // IDAT, IDAT back to back
    const z = [...deflateSync(Uint8Array.from([0, ...Array(8).fill(255), 0, ...Array(8).fill(255)]))];
    const half = z.length >> 1;
    await expect(decodePng(cat(head, chunk('IDAT', z.slice(0, half)), chunk('IDAT', z.slice(half)), iend))).resolves.toMatchObject({ width: 2 });
    // IEND with a body
    await expect(decodePng(cat(head, idat, chunk('IEND', [1])))).rejects.toThrow('IEND is not empty');
  });
});
