import { readFileSync } from 'node:fs';
import { DEFAULT_THRESHOLDS, decodePng, encodeAad, encodePng, hexToBytes, sha256, verifyFrame } from '@framemesh/protocol';
import type { Hex, RogueMode } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import { fakeRenderer } from './renderer.ts';
import type { RenderRequest } from './renderer.ts';
import { UPSCALE_FACTOR, produceFrame, sealFrame } from './rogue.ts';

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

// Each attack against the contract's own verifyFrame and its recorded vectors (real Blender renders, 384x216), with the
// worker's own produceFrame and sealFrame. The coordinator would hold exactly these refs and tiles.
describe('attacks against verifyFrame (protocol vectors)', () => {
  const dir = new URL('../../../packages/protocol/test/vectors/', import.meta.url);
  const vectors = JSON.parse(readFileSync(new URL('vectors.json', dir), 'utf8')) as {
    name: string; scene: string; frame: string; ref: string; tile: string; x: number; y: number;
  }[];
  const file = (f: string) => new Uint8Array(readFileSync(new URL(f, dir)));
  const PREIMAGE = `0x${'11'.repeat(32)}` as Hex;
  const NONCE = `0x${'22'.repeat(12)}` as Hex;
  const AAD = encodeAad('job-vec', 0, '0x02ab');

  /** Builds the blob the worker would upload for `mode` and verifies it as the coordinator would. */
  async function attack(mode: RogueMode | null, v: (typeof vectors)[number], render: (r: RenderRequest) => Promise<Uint8Array>) {
    const out = await produceFrame(mode, { ...req, res: { width: 384, height: 216 } }, render);
    const { ct } = await sealFrame(out, AAD, PREIMAGE, NONCE);
    return verifyFrame({
      ct, nonce: NONCE, aad: AAD, payment_hash: await sha256(hexToBytes(PREIMAGE)), preimage: PREIMAGE,
      ref_png: file(v.ref), tile_png: file(v.tile), x: v.x, y: v.y,
    });
  }

  for (const v of vectors.filter((x) => x.name.endsWith('honest'))) {
    const honest = async () => file(v.frame);
    describe(v.scene, () => {
      it('honest frame passes (control)', async () => {
        expect((await attack(null, v, honest)).verdict).toBe('PASS');
      });
      it('wrong_key: GCM_AUTH_FAIL', async () => {
        expect((await attack('wrong_key', v, honest)).verdict).toBe('GCM_AUTH_FAIL');
      });
      it('garbage: a valid PNG of the right size, SSIM_FAIL (not a decode error)', async () => {
        const r = await attack('garbage', v, honest);
        expect(r.verdict).toBe('SSIM_FAIL');
        expect(r.ssim).toBeGreaterThan(0); // 0 is what verifyFrame returns for an undecodable PNG
      });
      // Stand-in for the cheat's cheap render (128x72, 4 spp): the vector `fake-upscale` is that render scaled up with
      // Catmull-Rom, so sampling it at the centres of the 3x3 blocks gives the cheap render back. It is only a stand-in:
      // blender.live.test.ts measures the real cheat (real 4 spp render + the worker's upscale) on three scenes.
      it('upscale: SSIM_FAIL or TILE_FAIL', async () => {
        const fake = await decodePng(file(v.frame.replace('honest', 'fake-upscale')));
        const w = fake.width / UPSCALE_FACTOR, h = fake.height / UPSCALE_FACTOR;
        const data = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const o = ((y * UPSCALE_FACTOR + 1) * fake.width + x * UPSCALE_FACTOR + 1) * 4;
          data.set(fake.data.subarray(o, o + 4), (y * w + x) * 4);
        }
        const cheap = await encodePng({ width: w, height: h, data });
        const r = await attack('upscale', v, async () => cheap);
        console.log(`upscale x${UPSCALE_FACTOR} ${v.scene}: ${r.verdict} ssim=${r.ssim?.toFixed(4)} tile=${r.tile_score?.toFixed(4)}`);
        expect(['SSIM_FAIL', 'TILE_FAIL']).toContain(r.verdict);
        expect(r.ssim!).toBeGreaterThanOrEqual(DEFAULT_THRESHOLDS.ssim_min); // the vectors were picked to pass level 1: the verdict is the tile check
      });
    });
  }
});
