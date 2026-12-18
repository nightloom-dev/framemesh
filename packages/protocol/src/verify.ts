// verifyFrame (SPEC §4.5, §5.1; ADR-0005): hash → GCM → frame SSIM → tile check. Bad frame or payment → verdict, no throw; bad reference render/tile/x/y → throw.
import { DEFAULT_THRESHOLDS, REF_WIDTH, TILE_SIZE } from './constants.ts';
import { decryptFrame, hexToBytes, sha256 } from './crypto.ts';
import { crop, downscale, toGray } from './image.ts';
import type { Gray } from './image.ts';
import { decodePng } from './png.ts';
import { laplacianVariance, ssim } from './ssim.ts';
import type { VerifyInput, VerifyResult } from './types.ts';

/** The reference render comes from the artist side: an invalid one is a coordinator bug, so it throws rather than yielding a verdict. */
async function refGray(png: Uint8Array, what: string): Promise<Gray> {
  try {
    return toGray(await decodePng(png));
  } catch (e) {
    throw new Error(`verifyFrame: ${what} cannot be decoded`, { cause: e });
  }
}

/** Frame and payment come from an untrusted party: whatever arrives yields a verdict, never an exception. */
export async function verifyFrame(input: VerifyInput): Promise<VerifyResult> {
  const t0 = performance.now();
  const done = (r: Omit<VerifyResult, 'verify_ms'>): VerifyResult => ({ ...r, verify_ms: performance.now() - t0 });
  const { x, y } = input;
  const none = { ssim: null, tile_score: null, laplace_ratio: null };
  let hash: Uint8Array;
  try {
    hash = hexToBytes(input.preimage);
  } catch {
    return done({ verdict: 'HASH_MISMATCH', ...none });
  }
  if ((await sha256(hash)) !== input.payment_hash.toLowerCase()) return done({ verdict: 'HASH_MISMATCH', ...none });
  const png = await decryptFrame(input.ct, input.preimage, input.nonce, input.aad);
  if (!png) return done({ verdict: 'GCM_AUTH_FAIL', ...none });

  const th = input.thresholds ?? DEFAULT_THRESHOLDS;
  const frame = await decodePng(png).catch(() => null); // the frame, not the reference render: no exceptions escape
  if (!frame) return done({ verdict: 'SSIM_FAIL', ...none, ssim: 0, png });

  const ref = await refGray(input.ref_png, 'ref_png');
  const tile = await refGray(input.tile_png, 'tile_png');
  if (tile.width !== TILE_SIZE || tile.height !== TILE_SIZE) throw new Error(`verifyFrame: tile is ${tile.width}x${tile.height}, expected ${TILE_SIZE}x${TILE_SIZE}`);
  if (ref.width !== REF_WIDTH) throw new Error(`verifyFrame: reference width is ${ref.width}, expected ${REF_WIDTH}`);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) throw new Error(`verifyFrame: x,y = ${x},${y}, expected integers >= 0`);

  if (ref.width > frame.width || ref.height > frame.height) {
    return done({ verdict: 'SSIM_FAIL', ...none, ssim: 0, png });
  }
  const s = ssim(downscale(frame, ref.width, ref.height), ref);
  if (!(s >= th.ssim_min)) return done({ verdict: 'SSIM_FAIL', ...none, ssim: s, png });

  if (x + TILE_SIZE > frame.width || y + TILE_SIZE > frame.height) {
    return done({ verdict: 'TILE_FAIL', ssim: s, tile_score: 0, laplace_ratio: 0, png });
  }
  const cropped = crop(frame, x, y, TILE_SIZE);
  const tile_score = ssim(cropped, tile);
  const cv = laplacianVariance(cropped), tv = laplacianVariance(tile);
  // flat tile: the ratio is undefined; 1 if the crop is flat too, otherwise a large finite number (JSON has no Infinity)
  const laplace_ratio = tv > 0 ? cv / tv : cv > 0 ? 1e9 : 1;
  const ok = tile_score >= th.tile_ssim_min && laplace_ratio >= th.laplace_ratio_min;
  return done({ verdict: ok ? 'PASS' : 'TILE_FAIL', ssim: s, tile_score, laplace_ratio, png });
}
