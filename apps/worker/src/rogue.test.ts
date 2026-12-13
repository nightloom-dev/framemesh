import { readFileSync } from 'node:fs';
import { DEFAULT_THRESHOLDS, decodePng, encodeAad, encodePng, encryptFrame, hexToBytes, sha256, verifyFrame } from '@framemesh/protocol';
import type { Hex, RgbaImage } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import { fakeRenderer } from './renderer.ts';
import type { RenderRequest } from './renderer.ts';
import { UPSCALE_FACTOR, produceFrame } from './rogue.ts';

const req: RenderRequest = { job_id: 'j', k: 0, seed_k: 3, spp: 64, res: { width: 64, height: 48 }, scene: 'neon-fiber-crystal' };
const seen: RenderRequest[] = [];
const render = (r: RenderRequest): Promise<Uint8Array> => {
  seen.push(r);
  return fakeRenderer.render(r, new AbortController().signal);
};

describe('produceFrame', () => {
  it('honest: the renderer output as is', async () => {
    const out = await produceFrame(null, req, render);
    expect(out.wrongKey).toBe(false);
    expect(Buffer.from(out.png)).toEqual(Buffer.from(await render(req)));
  });
  it('wrong_key: honest PNG, flagged', async () => {
    expect((await produceFrame('wrong_key', req, render)).wrongKey).toBe(true);
  });
  it('garbage: a PNG of the requested size that is not the render', async () => {
    const out = await produceFrame('garbage', req, render);
    const img = await decodePng(out.png);
    expect([img.width, img.height]).toEqual([64, 48]);
    expect(Buffer.from(out.png)).not.toEqual(Buffer.from(await render(req)));
  });
  it('upscale: renders at 1/UPSCALE_FACTOR size with 4 spp, returns the full size', async () => {
    expect(UPSCALE_FACTOR).toBe(3);
    seen.length = 0;
    const out = await produceFrame('upscale', { ...req, res: { width: 384, height: 216 } }, render);
    expect(seen).toEqual([{ ...req, res: { width: 128, height: 72 }, spp: 4 }]);
    const img = await decodePng(out.png);
    expect([img.width, img.height]).toEqual([384, 216]);
    seen.length = 0;
    await produceFrame('upscale', { ...req, res: { width: 2, height: 1 } }, render);
    expect(seen[0]!.res).toEqual({ width: 1, height: 1 }); // at least 1
  });
});

// The protocol's recorded vectors (real Blender renders, 384x216) make the verdict reachable without Blender:
// the honest frame stands in for the cheat's cheap render, scaled down by area to 1/UPSCALE_FACTOR.
describe('upscale cheat against verifyFrame (protocol vectors)', () => {
  const dir = new URL('../../../packages/protocol/test/vectors/', import.meta.url);
  const vectors = JSON.parse(readFileSync(new URL('vectors.json', dir), 'utf8')) as {
    name: string; scene: string; frame: string; ref: string; tile: string; x: number; y: number;
  }[];
  const file = (f: string) => new Uint8Array(readFileSync(new URL(f, dir)));
  const shrink = (src: RgbaImage, w: number, h: number): RgbaImage => {
    const data = new Uint8ClampedArray(w * h * 4);
    const fx = src.width / w, fy = src.height / h;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
      let sum = 0;
      for (let j = 0; j < fy; j++) for (let i = 0; i < fx; i++) sum += src.data[((y * fy + j) * src.width + x * fx + i) * 4 + c]!;
      data[(y * w + x) * 4 + c] = sum / (fx * fy);
    }
    return { width: w, height: h, data };
  };
  const KEY = `0x${'11'.repeat(32)}` as Hex;
  const NONCE = `0x${'22'.repeat(12)}` as Hex;
  const AAD = encodeAad('job-vec', 0, '0x02ab');

  for (const v of vectors.filter((x) => x.name.endsWith('honest'))) {
    it(`${v.scene}: TILE_FAIL with the similarity above the minimum`, async () => {
      const honest = await decodePng(file(v.frame));
      const cheap = await encodePng(shrink(honest, honest.width / UPSCALE_FACTOR, honest.height / UPSCALE_FACTOR));
      const out = await produceFrame('upscale', { ...req, res: { width: honest.width, height: honest.height } }, async () => cheap);
      const { ct } = await encryptFrame(out.png, AAD, { key: KEY, nonce: NONCE });
      const r = await verifyFrame({
        ct, nonce: NONCE, aad: AAD, payment_hash: await sha256(hexToBytes(KEY)), preimage: KEY,
        ref_png: file(v.ref), tile_png: file(v.tile), x: v.x, y: v.y,
      });
      console.log(`upscale x${UPSCALE_FACTOR} ${v.scene}: ${r.verdict} ssim=${r.ssim?.toFixed(4)} tile=${r.tile_score?.toFixed(4)} laplace=${r.laplace_ratio?.toFixed(4)}`);
      expect(r.verdict).toBe('TILE_FAIL');
      expect(r.ssim!).toBeGreaterThanOrEqual(DEFAULT_THRESHOLDS.ssim_min);
    });
  }
});
