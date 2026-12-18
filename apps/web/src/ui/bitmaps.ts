// Decoded frames: one createImageBitmap per attempt, shared by the grid cell, the viewport and color analysis.
import { lumaHistogram } from '../light/analyze.ts';
import { CFG } from '../light/config.ts';

/** Pixel budget of the cache (~96 MB RGBA): the whole job at 384×216, about ten frames at 1920×1080. */
const BUDGET_PX = 24_000_000;
const cache = new Map<string, { bitmap: Promise<ImageBitmap>; px: number }>();
let total = 0;

/** PNG of attempt `key` (payment_hash) → ImageBitmap; a repeat call does not decode again. */
export function frameBitmap(key: string, png: Uint8Array): Promise<ImageBitmap> {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key); // most recently used goes to the end of the eviction queue
    cache.set(key, hit);
    return hit.bitmap;
  }
  const entry = { bitmap: createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' })), px: 0 };
  cache.set(key, entry);
  entry.bitmap.then(
    (bmp) => {
      entry.px = bmp.width * bmp.height;
      total += entry.px;
      for (const [k, e] of cache) {
        if (total <= BUDGET_PX) break;
        if (k === key || !e.px) continue;
        // ponytail: an evicted frame is not close()d, since it may be drawing right now; GC reclaims the memory
        cache.delete(k);
        total -= e.px;
      }
    },
    () => cache.delete(key),
  );
  return entry.bitmap;
}

/** Luminance histogram of the image (32 bins, max 255): same computation as FrameColor. */
export function bitmapHistogram(bmp: ImageBitmap): Uint8Array | null {
  const { w, h } = CFG.analysis;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(bmp, 0, 0, w, h);
  return lumaHistogram(ctx.getImageData(0, 0, w, h).data, w, h);
}
