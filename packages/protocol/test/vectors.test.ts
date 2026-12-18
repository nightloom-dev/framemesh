import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { crop, toGray } from '../src/image.ts';
import { ssim } from '../src/ssim.ts';
import { DEFAULT_THRESHOLDS, TILE_SIZE, decodePng, encodeAad, encryptFrame, hexToBytes, sha256, verifyFrame } from '../src/index.ts';
import type { Hex, Verdict } from '../src/index.ts';

// Vectors come from make-vectors.py (real Blender renders of the three demo scenes).
const DIR = join(import.meta.dirname, 'vectors');
const file = (f: string) => new Uint8Array(readFileSync(join(DIR, f)));
const vectors = JSON.parse(readFileSync(join(DIR, 'vectors.json'), 'utf8')) as {
  name: string; scene: string; frame: string; ref: string; tile: string; x: number; y: number; expect: Verdict;
}[];
const KEY = `0x${'11'.repeat(32)}` as Hex;
const NONCE = `0x${'22'.repeat(12)}` as Hex;
const AAD = encodeAad('job-vec', 0, '0x02ab');

describe('AC-2 vectors on demo scene frames', () => {
  it('vectors exist for all three scenes', () => {
    expect(new Set(vectors.map((v) => v.scene)).size).toBe(3);
  });
  for (const v of vectors) {
    it(`${v.name} → ${v.expect}`, async () => {
      const { ct } = await encryptFrame(file(v.frame), AAD, { key: KEY, nonce: NONCE });
      const r = await verifyFrame({
        ct, nonce: NONCE, aad: AAD, payment_hash: await sha256(hexToBytes(KEY)), preimage: KEY,
        ref_png: file(v.ref), tile_png: file(v.tile), x: v.x, y: v.y,
      });
      console.log(`${v.name}: ${r.verdict} ssim=${r.ssim?.toFixed(4) ?? '—'} tile_score=${r.tile_score?.toFixed(4) ?? '—'} laplace_ratio=${r.laplace_ratio?.toFixed(4) ?? '—'}`);
      expect(r.verdict).toBe(v.expect);
      // metrics from before change 920.55 (920.55 must not shift them by a single digit)
      if (v.name === 'neon-fiber-crystal honest') expect([r.ssim, r.tile_score, r.laplace_ratio]).toEqual([0.8804351176874577, 0.9989146250460142, 0.9982736725923143]);
      if (v.expect === 'TILE_FAIL' && v.name.includes('upscale-x3')) expect(r.ssim).toBeGreaterThanOrEqual(DEFAULT_THRESHOLDS.ssim_min); // ×3 upscale passes level 1 and fails on the tile
    });
  }
});

describe('SPEC §5.2 probe: border tile vs crop of the full render', () => {
  for (const v of vectors.filter((v) => v.name.endsWith('honest'))) {
    it(v.scene, async () => {
      const full = await decodePng(file(v.frame));
      const tile = await decodePng(file(v.tile));
      const c = crop(toGray(full), v.x, v.y, TILE_SIZE);
      const rgbaMax = Math.max(...Array.from({ length: TILE_SIZE * TILE_SIZE * 4 }, (_, i) => {
        const px = i >> 2, ch = i & 3;
        return Math.abs(full.data[((v.y + (px >> 6)) * full.width + v.x + (px & 63)) * 4 + ch]! - tile.data[i]!);
      }));
      const s = ssim(c, toGray(tile));
      console.log(`${v.scene}: border tile vs crop: SSIM=${s.toFixed(5)} max|Δ|=${rgbaMax}/255`);
      expect(s).toBeGreaterThanOrEqual(0.99);
    });
  }
});
