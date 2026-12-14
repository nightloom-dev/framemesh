import { decodePng, encodePng, encryptFrame } from '@framemesh/protocol';
import type { Hex, RgbaImage, RogueMode } from '@framemesh/protocol';
import type { RenderRequest } from './renderer.ts';

export interface FrameOutput {
  png: Uint8Array;
  /** true: encrypt with a random key unrelated to the invoice preimage (mode `wrong_key`). */
  wrongKey: boolean;
}

/** Upscale cheat: render at 1/UPSCALE_FACTOR of the size along each axis (384x216 -> 128x72), then scale up. */
export const UPSCALE_FACTOR = 3;
const UPSCALE_SPP = 4;

/** Catmull-Rom weights for the 4 taps around fractional offset t. */
const cubic = (t: number): number[] => {
  const t2 = t * t, t3 = t2 * t;
  return [(-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2];
};

function bicubicUpscale(src: RgbaImage, width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  const at = (x: number, y: number, c: number): number =>
    src.data[(Math.min(src.height - 1, Math.max(0, y)) * src.width + Math.min(src.width - 1, Math.max(0, x))) * 4 + c]!;
  for (let y = 0; y < height; y++) {
    const fy = ((y + 0.5) * src.height) / height - 0.5, y0 = Math.floor(fy), wy = cubic(fy - y0);
    for (let x = 0; x < width; x++) {
      const fx = ((x + 0.5) * src.width) / width - 0.5, x0 = Math.floor(fx), wx = cubic(fx - x0);
      for (let c = 0; c < 4; c++) {
        let v = 0;
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) v += wy[j]! * wx[i]! * at(x0 - 1 + i, y0 - 1 + j, c);
        data[(y * width + x) * 4 + c] = v;
      }
    }
  }
  return { width, height, data };
}

/**
 * The only place that makes the worker dishonest (SPEC §5.4). `render` is the honest renderer.
 *  - garbage: noise PNG of the requested size.
 *  - upscale: render at 1/UPSCALE_FACTOR of the resolution with 4 spp, bicubic upscale to the requested size.
 *  - wrong_key: honest PNG, flagged so the caller encrypts with a key that is not the preimage.
 */
export async function produceFrame(
  mode: RogueMode | null,
  req: RenderRequest,
  render: (req: RenderRequest) => Promise<Uint8Array>,
): Promise<FrameOutput> {
  const { width, height } = req.res;
  if (mode === 'garbage') {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let o = 0; o < data.length; o += 65536) crypto.getRandomValues(data.subarray(o, o + 65536));
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return { png: await encodePng({ width, height, data }), wrongKey: false };
  }
  if (mode === 'upscale') {
    const small = {
      width: Math.max(1, Math.round(width / UPSCALE_FACTOR)),
      height: Math.max(1, Math.round(height / UPSCALE_FACTOR)),
    };
    const img = await decodePng(await render({ ...req, res: small, spp: UPSCALE_SPP }));
    return { png: await encodePng(bicubicUpscale(img, width, height)), wrongKey: false };
  }
  return { png: await render(req), wrongKey: mode === 'wrong_key' };
}

/**
 * The encryption step of a frame, shared by the worker and the tests: honest frames are encrypted with the invoice
 * preimage; `wrong_key` frames with a fresh random key (the invoice stays real, the key does not open the blob).
 */
export const sealFrame = (out: FrameOutput, aad: string, preimage: Hex, nonce: Hex) =>
  encryptFrame(out.png, aad, { key: out.wrongKey ? undefined : preimage, nonce });
