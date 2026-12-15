import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtures } from '@framemesh/protocol/fixtures';
import { MAX_FRAME_PIXELS, MAX_FRAME_SIDE, REF_SPP, TILE_SIZE, decodePng, encodePng, encryptFrame, fromBase64, toBase64, verifyFrame } from '@framemesh/protocol';
import type { CoordinatorMessage, Hex, JobEvent, Resolution, WorkerId } from '@framemesh/protocol';
import { createCoordinator } from './core.ts';
import type { JobSpec } from './core.ts';
import { TILE_VARIANCE_MIN, createReferences, refSize, tileBorder } from './refs.ts';
import type { Border, RefsJob, RenderRequest, SceneRenderer } from './refs.ts';

const FULL: Resolution = { width: 384, height: 216 };
const job = (res: Resolution = FULL): RefsJob => ({ scene: 'neon-fiber-crystal', spp: 12, res, seed: 100 });

/**
 * Rough model of Blender's border: float32 product, fraction dropped. Blender may round differently in corner cases;
 * the pinned-values test above is the one that guards the half-pixel recipe.
 */
const px = (f: number, n: number) => Math.floor(Math.fround(f * n));
const rectOf = (b: Border, w: number, h: number) => ({
  x: px(b.min_x, w),
  y: h - px(b.max_y, h),
  w: px(b.max_x, w) - px(b.min_x, w),
  h: px(b.max_y, h) - px(b.min_y, h),
});

/** a textured grey frame: smooth waves plus per-pixel noise (so the tile has detail) */
function frameOf(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const noise = (Math.imul((x * 73856093) ^ (y * 19349663), 2654435761) >>> 24) / 255;
      const v = 128 + 70 * Math.sin(x * 0.07) * Math.cos(y * 0.05) + 40 * noise;
      data.set([v, v, v, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}

/** area average, like the contract's downscale */
function shrink(src: ReturnType<typeof frameOf>, w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * src.width) / w);
      const x1 = Math.max(Math.floor(((x + 1) * src.width) / w), x0 + 1);
      const y0 = Math.floor((y * src.height) / h);
      const y1 = Math.max(Math.floor(((y + 1) * src.height) / h), y0 + 1);
      let sum = 0;
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) sum += src.data[(j * src.width + i) * 4]!;
      const v = sum / ((x1 - x0) * (y1 - y0));
      data.set([v, v, v, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}

/** renders one virtual frame: full size, a border crop like Blender (half-pixel recipe), or an area-averaged reference */
function fakeRenderer(full: Resolution = FULL, opts: { fail?: (r: RenderRequest) => boolean; size?: (r: RenderRequest) => Resolution | undefined } = {}) {
  const requests: RenderRequest[] = [];
  const frame = frameOf(full.width, full.height);
  const renderer: SceneRenderer = {
    async render(r) {
      requests.push(r);
      if (opts.fail?.(r)) throw new Error('blender exited with code 1');
      const forced = opts.size?.(r);
      if (forced) return encodePng(frameOf(forced.width, forced.height));
      if (r.border) {
        const c = rectOf(r.border, r.width, r.height);
        const data = new Uint8ClampedArray(c.w * c.h * 4);
        for (let j = 0; j < c.h; j++) data.set(frame.data.subarray(((c.y + j) * full.width + c.x) * 4, ((c.y + j) * full.width + c.x + c.w) * 4), j * c.w * 4);
        return encodePng({ width: c.w, height: c.h, data });
      }
      return encodePng(r.width === full.width ? frame : shrink(frame, r.width, r.height));
    },
  };
  return { renderer, requests, frame };
}

const seq = (...n: number[]) => {
  let i = 0;
  return () => n[i++ % n.length]!;
};

describe('createReferences', () => {
  it('sends the reference and the tile requests with the calibrated settings', async () => {
    const { renderer, requests } = fakeRenderer();
    const refs = createReferences({ renderer, jobs: () => job(), randomInt: seq(100, 36) }); // x = 100, y = 36
    await refs.prepare('j', 5);
    expect(requests).toEqual([
      { scene: 'neon-fiber-crystal', k: 5, seed: 105, samples: REF_SPP, width: 128, height: 72, denoise: true },
      {
        scene: 'neon-fiber-crystal',
        k: 5,
        seed: 105,
        samples: 12,
        width: 384,
        height: 216,
        denoise: false,
        border: { min_x: 100.5 / 384, max_x: 164.5 / 384, min_y: 116.5 / 216, max_y: 180.5 / 216 },
      },
    ]);
    expect(await refs.get('j', 5)).toMatchObject({ k: 5, x: 100, y: 36 });
  });

  it('reference keeps the frame proportion at width 128', () => {
    expect(refSize({ width: 384, height: 216 })).toEqual({ width: 128, height: 72 });
    expect(refSize({ width: 640, height: 480 })).toEqual({ width: 128, height: 96 });
    expect(refSize({ width: 1920, height: 1080 })).toEqual({ width: 128, height: 72 });
    expect(refSize({ width: 1000, height: 333 })).toEqual({ width: 128, height: 43 });
  });

  it('the border is exactly 64x64 pixels for every position, edges included', () => {
    for (const [w, h] of [[384, 216], [640, 360], [200, 130]] as const) {
      for (let y = 0; y <= h - TILE_SIZE; y++) {
        for (const x of [0, w - TILE_SIZE]) expect(rectOf(tileBorder(x, y, w, h), w, h)).toEqual({ x, y, w: TILE_SIZE, h: TILE_SIZE });
      }
      for (let x = 0; x <= w - TILE_SIZE; x++) {
        for (const y of [0, h - TILE_SIZE]) expect(rectOf(tileBorder(x, y, w, h), w, h)).toEqual({ x, y, w: TILE_SIZE, h: TILE_SIZE });
      }
    }
  });

  it('keeps the tile inside the frame for the extreme random values and many draws', async () => {
    const { renderer } = fakeRenderer();
    const low = createReferences({ renderer, jobs: () => job(), randomInt: () => 0 });
    await low.prepare('j', 0);
    expect(await low.get('j', 0)).toMatchObject({ x: 0, y: 0 });
    const high = createReferences({ renderer, jobs: () => job(), randomInt: (max) => max - 1 });
    await high.prepare('j', 0);
    expect(await high.get('j', 0)).toMatchObject({ x: 384 - 64, y: 216 - 64 });

    const small: Resolution = { width: 134, height: 66 };
    const real = createReferences({ renderer: fakeRenderer(small).renderer, jobs: () => job(small), customMaxRes: small });
    const seen = new Set<string>();
    for (let k = 0; k < 40; k++) {
      await real.prepare('s', k);
      const r = await real.get('s', k);
      expect(r.x >= 0 && r.x + 64 <= 134 && r.y >= 0 && r.y + 64 <= 66).toBe(true);
      seen.add(`${r.x},${r.y}`);
    }
    expect(seen.size).toBeGreaterThan(5); // 71*3 = 213 positions, not a constant
  });

  it('never repeats the coordinates of an earlier attempt of the same frame', async () => {
    const tiny: Resolution = { width: 128, height: 64 }; // 65 positions only
    const refs = createReferences({ renderer: fakeRenderer(tiny).renderer, jobs: () => job(tiny) });
    const xs: number[] = [];
    for (let n = 0; n < 65; n++) {
      await refs.prepare('j', 0);
      xs.push((await refs.get('j', 0)).x);
    }
    expect(xs.sort((a, b) => a - b)).toEqual(Array.from({ length: 65 }, (_, i) => i));
    await expect(refs.prepare('j', 0)).rejects.toThrow(/no unused tile position/);
    await refs.prepare('j', 1); // another frame has its own history

    // a stuck random source cannot hang prepare
    const stuck = createReferences({ renderer: fakeRenderer(tiny).renderer, jobs: () => job(tiny), randomInt: () => 0 });
    await stuck.prepare('j', 0);
    await expect(stuck.prepare('j', 0)).rejects.toThrow(/could not draw/);
  });

  it('overlapping prepares of one frame both succeed and leave one of the two drawn tiles', async () => {
    const { renderer } = fakeRenderer();
    const refs = createReferences({ renderer, jobs: () => job(), randomInt: seq(1, 1, 2, 2) });
    await Promise.all([refs.prepare('j', 0), refs.prepare('j', 0)]);
    expect([1, 2]).toContain((await refs.get('j', 0)).x);
  });

  it('rejects a PNG of the wrong size from the renderer (reference or tile)', async () => {
    const badRef = createReferences({ renderer: fakeRenderer(FULL, { size: (r) => (r.denoise ? { width: 128, height: 73 } : undefined) }).renderer, jobs: () => job() });
    await expect(badRef.prepare('j', 0)).rejects.toThrow(/reference: rendered 128x73, expected 128x72/);
    const badTile = createReferences({ renderer: fakeRenderer(FULL, { size: (r) => (r.border ? { width: 64, height: 65 } : undefined) }).renderer, jobs: () => job() });
    await expect(badTile.prepare('j', 0)).rejects.toThrow(/tile: rendered 64x65, expected 64x64/);
    await expect(badTile.get('j', 0)).rejects.toThrow();
  });

  it('refuses output the contract decoder cannot use (palette, truncated, wrong chunk type, garbage) and keeps nothing', async () => {
    const good = await encodePng(frameOf(128, 72));
    const goodTile = await encodePng(frameOf(64, 64));
    const palette = (w: number, h: number) => {
      const chunk = (type: string, body: number[]) => [...u32(body.length), ...[...type].map((c) => c.charCodeAt(0)), ...body, 0, 0, 0, 0];
      const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
      return Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', [...u32(w), ...u32(h), 8, 3, 0, 0, 0]), ...chunk('PLTE', [0, 0, 0]), ...chunk('IDAT', [120, 156, 3, 0, 0, 0, 0, 1]), ...chunk('IEND', [])]);
    };
    const badType = (png: Uint8Array) => Uint8Array.from(png, (b, i) => (i >= 12 && i < 16 ? 0x58 : b)); // IHDR -> XXXX
    const variants: [string, (png: Uint8Array, w: number, h: number) => Uint8Array][] = [
      ['palette', (_, w, h) => palette(w, h)],
      ['truncated', (png) => png.subarray(0, png.length - 20)],
      ['wrong chunk type', (png) => badType(png)],
      ['garbage', () => new Uint8Array(40)],
    ];
    for (const [name, make] of variants) {
      for (const which of ['ref', 'tile'] as const) {
        const refs = createReferences({
          renderer: { render: async (r) => (!!r.border === (which === 'tile') ? make(r.border ? goodTile : good, r.width > 128 ? 64 : 128, r.border ? 64 : 72) : r.border ? goodTile : good) },
          jobs: () => job(),
        });
        await expect(refs.prepare('j', 0), `${name} ${which}`).rejects.toThrow(/not a usable PNG/);
        await expect(refs.get('j', 0)).rejects.toThrow(/nothing prepared/);
      }
    }
  });

  it('a failing renderer rejects prepare and leaves get rejecting; a later success works', async () => {
    let fail = true;
    const { renderer } = fakeRenderer(FULL, { fail: (r) => fail && !!r.border });
    const refs = createReferences({ renderer, jobs: () => job() });
    await expect(refs.prepare('j', 0)).rejects.toThrow(/blender exited/);
    await expect(refs.get('j', 0)).rejects.toThrow(/nothing prepared/);
    fail = false;
    await refs.prepare('j', 0);
    await expect(refs.get('j', 0)).resolves.toMatchObject({ k: 0 });
  });

  it('keeps the previous attempt when a re-prepare fails, and takes the new one when it succeeds', async () => {
    let fail = false;
    const { renderer } = fakeRenderer(FULL, { fail: () => fail });
    const refs = createReferences({ renderer, jobs: () => job() });
    await refs.prepare('j', 0);
    const first = await refs.get('j', 0);
    fail = true;
    await expect(refs.prepare('j', 0)).rejects.toThrow();
    expect(await refs.get('j', 0)).toBe(first);
    fail = false;
    await refs.prepare('j', 0);
    expect(await refs.get('j', 0)).not.toBe(first);
  });

  it('get answers from the state at the call: a prepare started afterwards does not change it', async () => {
    const { renderer } = fakeRenderer();
    const refs = createReferences({ renderer, jobs: () => job() });
    await refs.prepare('j', 0);
    const snapshot = refs.get('j', 0); // not awaited yet
    await refs.prepare('j', 0);
    const [snap, now] = [await snapshot, await refs.get('j', 0)];
    expect(snap).not.toBe(now);
    expect(`${snap.x},${snap.y}`).not.toBe(`${now.x},${now.y}`);
  });

  it('rejects get for an unknown job, prepare for an unknown job or a frame smaller than a tile', async () => {
    const { renderer } = fakeRenderer();
    const refs = createReferences({ renderer, jobs: (id) => (id === 'narrow' ? job({ width: 127, height: 72 }) : id === 'low' ? job({ width: 200, height: 63 }) : undefined) });
    await expect(refs.get('nope', 0)).rejects.toThrow();
    await expect(refs.prepare('nope', 0)).rejects.toThrow(/unknown job/);
    await expect(refs.prepare('narrow', 0)).rejects.toThrow(/below the minimum 128x64/);
    await expect(refs.prepare('low', 0)).rejects.toThrow(/below the minimum 128x64/);
  });

  it('forget drops the job material', async () => {
    const { renderer } = fakeRenderer();
    const refs = createReferences({ renderer, jobs: () => job() });
    await refs.prepare('j', 0);
    await refs.prepare('other', 0);
    refs.forget('j');
    await expect(refs.get('j', 0)).rejects.toThrow();
    await expect(refs.get('other', 0)).resolves.toBeTruthy();
  });

  it('refuses a CUSTOM_MAX_RES above the contract pixel limit at creation', () => {
    const { renderer } = fakeRenderer();
    expect(MAX_FRAME_PIXELS).toBe(1920 * 1080);
    expect(() => createReferences({ renderer, jobs: () => undefined, customMaxRes: { width: 1920, height: 1081 } })).toThrow(/MAX_FRAME_PIXELS/);
    expect(() => createReferences({ renderer, jobs: () => undefined, customMaxRes: { width: 1920, height: 1080 } })).not.toThrow();
  });

  it('returns what verifyFrame accepts as references: honest frame PASS, wrong tile position FAIL', async () => {
    const { renderer, frame } = fakeRenderer();
    const refs = createReferences({ renderer, jobs: () => job() });
    await refs.prepare('j', 3);
    const r = await refs.get('j', 3);
    const ref = await decodePng(fromBase64(r.ref_png));
    expect([ref.width, ref.height]).toEqual([128, 72]);
    const { preimage } = fixtures.events.frame_paid;
    const { payment_hash } = fixtures.events.frame_encrypted;
    const { aad, nonce } = fixtures.workerMessages.frame_ready;
    const enc = await encryptFrame(await encodePng(frame), aad, { key: preimage, nonce });
    const input = { ct: enc.ct, nonce, aad, payment_hash, preimage, ref_png: fromBase64(r.ref_png), tile_png: fromBase64(r.tile_png), x: r.x, y: r.y };
    expect(await verifyFrame(input)).toMatchObject({ verdict: 'PASS' });
    expect(await verifyFrame({ ...input, x: (r.x + 32) % 320 })).toMatchObject({ verdict: 'TILE_FAIL' });
  });
});

/** reference served by `refPixel`, tile and frame from the textured fake */
function withRef(refPixel: (x: number, y: number, textured: number) => number | [number, number, number], full: Resolution = FULL) {
  const base = fakeRenderer(full);
  const renderer: SceneRenderer = {
    async render(r) {
      if (!r.denoise) return base.renderer.render(r);
      const t = frameOf(r.width, r.height);
      for (let y = 0; y < r.height; y++) for (let x = 0; x < r.width; x++) {
        const v = refPixel(x, y, t.data[(y * r.width + x) * 4]!);
        t.data.set(typeof v === 'number' ? [v, v, v, 255] : [...v, 255], (y * r.width + x) * 4);
      }
      return encodePng(t);
    },
  };
  return renderer;
}


describe('tile choice by the reference', () => {
  it('picks only tiles on the textured half when the other half of the reference is flat', async () => {
    const refs = createReferences({ renderer: withRef((x, _y, v) => (x < 64 ? 128 : v)), jobs: () => job() });
    for (let k = 0; k < 60; k++) {
      await refs.prepare('j', k);
      const r = await refs.get('j', k);
      expect(r.x, `frame ${k}`).toBeGreaterThan(128); // x <= 128 covers reference columns 0..63 only: flat
    }
  });

  it('still chooses a tile on an entirely flat reference, from the first candidate; the random source is the only source', async () => {
    let calls = 0;
    const rand = (max: number) => (calls++ * 7) % max;
    const refs = createReferences({ renderer: withRef(() => 128), jobs: () => job(), randomInt: rand });
    await refs.prepare('j', 0);
    expect(await refs.get('j', 0)).toMatchObject({ x: 0, y: 7 });
    expect(calls).toBe(64); // 32 candidates, x and y each
  });

  it('takes the first candidate that reaches TILE_VARIANCE_MIN and stops drawing', async () => {
    let calls = 0;
    const xs = [0, 5, 300, 7];
    const rand = (max: number) => (calls++ % 2 ? 0 : xs[(calls - 1) / 2]! % max);
    const refs = createReferences({ renderer: withRef((x, _y, v) => (x >= 96 ? v : 128)), jobs: () => job(), randomInt: rand });
    await refs.prepare('j', 0);
    expect(await refs.get('j', 0)).toMatchObject({ x: 300 });
    expect(calls).toBe(6);
  });

  it('after 32 candidates without a textured one takes the most textured of them', async () => {
    // columns 100..127 carry a faint checker: variance 9 < TILE_VARIANCE_MIN, flat elsewhere
    expect(9).toBeLessThan(TILE_VARIANCE_MIN);
    const faint = (x: number, y: number) => (x >= 100 ? 128 + (((x + y) & 1) ? 3 : -3) : 128);
    let calls = 0;
    const rand = (max: number) => (calls++ % 2 ? 0 : (((calls - 1) / 2 === 20 ? 300 : (calls - 1) / 2) % max));
    const refs = createReferences({ renderer: withRef((x, y) => faint(x, y)), jobs: () => job(), randomInt: rand });
    await refs.prepare('j', 0);
    expect(await refs.get('j', 0)).toMatchObject({ x: 300 });
    expect(calls).toBe(64);
  });
});

describe('more tile choice and attempt cases', () => {
  it('a reference flat in its upper half gets tiles in the lower half only (y mapping)', async () => {
    const refs = createReferences({ renderer: withRef((_x, y, v) => (y < 36 ? 128 : v)), jobs: () => job() });
    for (let k = 0; k < 60; k++) {
      await refs.prepare('j', k);
      expect((await refs.get('j', k)).y, `frame ${k}`).toBeGreaterThan(44); // y <= 44 covers reference rows 0..35 only
    }
  });

  it('judges a coloured reference by luminance of all channels (texture only in green and blue)', async () => {
    const refs = createReferences({ renderer: withRef((x, _y, v): [number, number, number] => [128, x < 64 ? 128 : v, x < 64 ? 128 : 255 - v]), jobs: () => job() });
    for (let k = 0; k < 60; k++) {
      await refs.prepare('j', k);
      expect((await refs.get('j', k)).x, `frame ${k}`).toBeGreaterThan(128);
    }
  });

  it('accepts a candidate whose variance is exactly TILE_VARIANCE_MIN', async () => {
    expect(TILE_VARIANCE_MIN).toBe(16);
    let calls = 0;
    // checker 124/132: mean 128, every deviation 4, variance 16 on the even 22x22 area under the tile at (0, 0)
    const refs = createReferences({ renderer: withRef((x, y) => ((x + y) & 1 ? 132 : 124)), jobs: () => job(), randomInt: () => (calls++, 0) });
    await refs.prepare('j', 0);
    expect(calls).toBe(2);
  });

  it('overlapping attempts with the same draws still get different tiles', async () => {
    const { renderer, requests } = fakeRenderer();
    const draws = [1, 1, 1, 1, 2, 2];
    let i = 0;
    const refs = createReferences({ renderer, jobs: () => job(), randomInt: () => draws[i++]! });
    await Promise.all([refs.prepare('j', 0), refs.prepare('j', 0)]);
    const borders = requests.filter((r) => r.border).map((r) => JSON.stringify(r.border));
    expect(borders.length).toBe(2);
    expect(new Set(borders).size).toBe(2);
  });

  it('an attempt that started earlier and finishes last does not overwrite the one that started later', async () => {
    const base = fakeRenderer();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let refs_ = 0;
    const renderer: SceneRenderer = {
      render: async (r) => {
        if (r.denoise && ++refs_ === 1) await gate; // the reference of the attempt that started first is slow
        return base.renderer.render(r);
      },
    };
    const refs = createReferences({ renderer, jobs: () => job(), randomInt: seq(1, 1, 2, 2) });
    const a = refs.prepare('j', 0);
    const b = refs.prepare('j', 0);
    await b;
    const second = await refs.get('j', 0);
    expect(second).toMatchObject({ x: 1, y: 1 }); // the first draw: b chose first, a is still rendering its reference
    release();
    await a;
    expect(await refs.get('j', 0)).toEqual(second); // a chose (2, 2) later, but b started later and keeps the frame
  });

  it('gives the explicit error when an overlapping attempt took the last free position', async () => {
    const tiny: Resolution = { width: 128, height: 64 }; // 65 positions
    const refs = createReferences({ renderer: fakeRenderer(tiny).renderer, jobs: () => job(tiny) });
    for (let n = 0; n < 64; n++) await refs.prepare('j', 0);
    const results = await Promise.allSettled([refs.prepare('j', 0), refs.prepare('j', 0)]);
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(failed.length).toBe(1);
    expect(failed[0]!.reason).toBeInstanceOf(Error);
    expect(String(failed[0]!.reason.message)).toMatch(/no unused tile position/);
  });

  it('refuses a frame above the side or pixel limit', async () => {
    const { renderer } = fakeRenderer();
    const refs = createReferences({ renderer, jobs: (id) => job(id === 'wide' ? { width: 8193, height: 64 } : id === 'big' ? { width: 1921, height: 1081 } : { width: 64 * 128, height: 64 }) });
    await expect(refs.prepare('wide', 0)).rejects.toThrow(/above the maximum/);
    await expect(refs.prepare('big', 0)).rejects.toThrow(/above the maximum/);
    await expect(refs.prepare('ok', 0)).resolves.toBeUndefined(); // 8192x64 is on the limit and passes
  });

  it('accepts exactly the pixel limit (1920x1080) and refuses a height above the side limit with a legal width', async () => {
    const stop = new Error('stop after the size check');
    const renderer: SceneRenderer = { render: async () => Promise.reject(stop) };
    const resOf: Record<string, Resolution> = {
      exact: { width: 1920, height: MAX_FRAME_PIXELS / 1920 },
      tall: { width: 128, height: MAX_FRAME_SIDE + 1 }, // 1.05M pixels: only the side check can refuse it
    };
    const refs = createReferences({ renderer, jobs: (id) => job(resOf[id]!) });
    expect(resOf.exact!.width * resOf.exact!.height).toBe(MAX_FRAME_PIXELS);
    await expect(refs.prepare('exact', 0)).rejects.toBe(stop); // got past the limits, failed in the renderer
    await expect(refs.prepare('tall', 0)).rejects.toThrow(/above the maximum/);
  });

  it('releasing the gates of two overlapping reference renders at once never gives both the same tile position', async () => {
    const base = fakeRenderer();
    const gates: Array<() => void> = [];
    const renderer: SceneRenderer = {
      render: async (r) => {
        const png = await base.renderer.render(r); // encoded before the gate: after it both attempts resume in the same tick
        if (r.denoise) await new Promise<void>((res) => gates.push(res));
        return png;
      },
    };
    const refs = createReferences({ renderer, jobs: () => job(), randomInt: seq(1, 1, 1, 1, 2, 2) });
    const both = Promise.all([refs.prepare('j', 0), refs.prepare('j', 0)]);
    for (const t0 = performance.now(); gates.length < 2 && performance.now() - t0 < 15_000; ) await new Promise((r) => setImmediate(r));
    expect(gates.length).toBe(2);
    // a fake setImmediate makes any await-point between the choice and the reservation a visible hole: the second
    // attempt then chooses while the first has not reserved yet
    vi.useFakeTimers({ toFake: ['setImmediate'] });
    try {
      let settled = false;
      void both.then(() => (settled = true), () => (settled = true));
      for (const g of gates) g(); // both at the same moment
      for (const t0 = performance.now(); !settled && performance.now() - t0 < 15_000; ) {
        await new Promise((r) => setTimeout(r, 2));
        await vi.advanceTimersByTimeAsync(1);
      }
      expect(settled, 'both attempts finish').toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await both;
    const borders = base.requests.filter((r) => r.border).map((r) => JSON.stringify(r.border));
    expect(borders.length).toBe(2);
    expect(new Set(borders).size).toBe(2);
  });
});

describe('references inside the engine', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); // setImmediate stays real: PNG coding is real async work
    vi.setSystemTime(1_765_000_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it('tile coordinates and reference bytes reach no worker message and no event before frame_paid (AC-6)', async () => {
    const { renderer, requests } = fakeRenderer();
    const spec: JobSpec = { job_id: 'j1', scene: 'neon-fiber-crystal', frames: 6, price: 1000, spp: 12, res: FULL, seed: 100 };
    const refs = createReferences({ renderer, jobs: (id) => (id === spec.job_id ? spec : undefined) });
    const sent: CoordinatorMessage[] = [];
    let n = 0;
    let verdicts = 0;
    let prepares = 0;
    const c = createCoordinator({
      clock: { now: () => Date.now() },
      workers: {
        send(w, msg) {
          sent.push(msg);
          if (msg.type === 'assign') setTimeout(() => c.onWorkerMessage(w, { ...fixtures.workerMessages.frame_ready, job_id: msg.job_id, k: msg.k }), 5);
        },
      },
      payments: {
        check: async () => ({ ok: true, payment_hash: `0x${(++n).toString(16).padStart(64, '0')}` as Hex }),
        pay: async () => ({ ok: true, preimage: fixtures.events.frame_paid.preimage, fee: 5, payment_ms: 1 }),
        // the first verdict is a FAIL: that frame is re-assigned and must get a new tile
        verify: async () => ({ verdict: verdicts++ === 0 ? 'TILE_FAIL' : 'PASS', ssim: 0.9, tile_score: 0.9, laplace_ratio: 0.9, verify_ms: 1 }),
      },
      references: { prepare: (id, k) => (prepares++, refs.prepare(id, k)) },
    });
    c.submit(spec);
    (['w1', 'w2', 'w3'] as WorkerId[]).forEach((w) => c.workerConnected(w));
    // PNG coding is real thread-pool work of unknown duration: drive until the job is done. The bound is real time
    // (performance.now; Date is faked and never moves by itself) and fails with a readable message instead of hanging.
    const t0 = performance.now();
    while (c.info('j1')?.status !== 'done') {
      if (performance.now() - t0 > 15_000) throw new Error(`job j1 not done after 15 s of real time: ${JSON.stringify(c.info('j1'))}`);
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(c.info('j1')).toMatchObject({ status: 'done', verified: 6 });
    expect(prepares).toBe(7); // six frames and the re-assigned one

    // the secrets: every tile position ever drawn and every reference and tile image rendered
    const tileReqs = requests.filter((r) => r.border);
    const tiles = tileReqs.map((r) => rectOf(r.border!, r.width, r.height));
    expect(tiles.length).toBe(7);
    const clean = fakeRenderer().renderer;
    const images = await Promise.all(requests.map(async (r) => toBase64(await clean.render(r))));

    const early = c.history('j1').filter((e: JobEvent) => e.type !== 'frame_paid' && e.type !== 'frame_verified' && e.type !== 'circuit_breaker' && e.type !== 'job_done');
    const seen = JSON.stringify([...sent, ...early]);
    expect(sent.some((m) => m.type === 'assign')).toBe(true);
    // exact key sets: only what the contract defines for that message or event type
    const fx = fixtures as unknown as { coordinatorMessages: Record<string, object>; events: Record<string, object> };
    // `price` of assign is in the contract (ADR-0009) and joins the fixture later: the set is the fixture's plus it
    const keys = (type: string) => [...new Set([...Object.keys(fx.coordinatorMessages[type]!), ...(type === 'assign' ? ['price'] : [])])].sort();
    for (const m of sent) expect(Object.keys(m).sort(), m.type).toEqual(keys(m.type));
    for (const e of early) {
      const allowed = Object.keys(fx.events[e.type]!);
      const got = Object.keys(e);
      if (e.type === 'job_state') expect(got.every((key) => allowed.includes(key)), 'job_state keys').toBe(true);
      else expect(got.sort(), e.type).toEqual([...allowed].sort());
    }
    // second net: the values
    for (const t of tiles) {
      for (const r of tileReqs.filter((q) => JSON.stringify(rectOf(q.border!, q.width, q.height)) === JSON.stringify(t))) {
        for (const f of Object.values(r.border!)) expect(seen).not.toContain(String(f));
      }
      expect(seen).not.toContain(`"x":${t.x},`);
      expect(seen).not.toContain(`"x":${t.x}}`);
      expect(seen).not.toContain(`"y":${t.y},`);
      expect(seen).not.toContain(`"y":${t.y}}`);
    }
    for (const img of images) expect(seen).not.toContain(img.slice(0, 64));
    expect(seen).not.toMatch(/tile_png|ref_png|"x":|"y":/);

    // the re-assigned frame got a different tile each time
    const byK = new Map<number, string[]>();
    for (const r of tileReqs) byK.set(r.k, [...(byK.get(r.k) ?? []), JSON.stringify(r.border)]);
    expect([...byK.values()].some((l) => l.length === 2)).toBe(true);
    for (const l of byK.values()) expect(new Set(l).size).toBe(l.length);
  }, 20_000);
});
