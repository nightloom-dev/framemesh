// verifyFrame (SPEC §4.5, §5.1; ADR-0005): хэш → GCM → SSIM кадра → tile-check. Вход недоверенный: провалы — вердикт, не throw.
import { DEFAULT_THRESHOLDS, TILE_SIZE } from './constants.ts';
import { decryptFrame, hexToBytes, sha256 } from './crypto.ts';
import { crop, downscale, toGray } from './image.ts';
import type { Gray } from './image.ts';
import { decodePng } from './png.ts';
import { laplacianVariance, ssim } from './ssim.ts';
import type { VerifyInput, VerifyResult } from './types.ts';

const gray = (png: Uint8Array): Promise<Gray | null> => decodePng(png).then(toGray, () => null);

export async function verifyFrame(input: VerifyInput): Promise<VerifyResult> {
  const t0 = performance.now();
  const done = (r: Omit<VerifyResult, 'verify_ms'>): VerifyResult => ({ ...r, verify_ms: performance.now() - t0 });
  const none = { ssim: null, tile_score: null, laplace_ratio: null };
  if ((await sha256(hexToBytes(input.preimage))) !== input.payment_hash.toLowerCase()) {
    return done({ verdict: 'HASH_MISMATCH', ...none });
  }
  const png = await decryptFrame(input.ct, input.preimage, input.nonce, input.aad);
  if (!png) return done({ verdict: 'GCM_AUTH_FAIL', ...none });

  const th = input.thresholds ?? DEFAULT_THRESHOLDS;
  const [frame, ref] = await Promise.all([gray(png), gray(input.ref_png)]);
  if (!frame || !ref || ref.width > frame.width || ref.height > frame.height) {
    return done({ verdict: 'SSIM_FAIL', ...none, ssim: 0, png });
  }
  const s = ssim(downscale(frame, ref.width, ref.height), ref);
  if (!(s >= th.ssim_min)) return done({ verdict: 'SSIM_FAIL', ...none, ssim: s, png });

  const { x, y } = input;
  const tile = await gray(input.tile_png);
  const inside =
    Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x + TILE_SIZE <= frame.width && y + TILE_SIZE <= frame.height;
  if (!tile || !inside || tile.width !== TILE_SIZE || tile.height !== TILE_SIZE) {
    return done({ verdict: 'TILE_FAIL', ssim: s, tile_score: 0, laplace_ratio: 0, png });
  }
  const cropped = crop(frame, x, y, TILE_SIZE);
  const tile_score = ssim(cropped, tile);
  const cv = laplacianVariance(cropped), tv = laplacianVariance(tile);
  // плоский тайл: отношение не определено; 1 при плоском кропе, иначе большое конечное число (JSON без Infinity)
  const laplace_ratio = tv > 0 ? cv / tv : cv > 0 ? 1e9 : 1;
  const ok = tile_score >= th.tile_ssim_min && laplace_ratio >= th.laplace_ratio_min;
  return done({ verdict: ok ? 'PASS' : 'TILE_FAIL', ssim: s, tile_score, laplace_ratio, png });
}
