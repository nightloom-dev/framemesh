// Декодированные кадры: один createImageBitmap на попытку — для клетки сетки, вьюпорта и анализа цвета.
import { lumaHistogram } from '../light/analyze.ts';
import { CFG } from '../light/config.ts';

/** Сколько пикселей держит кэш (~96 МБ RGBA): 384×216 — весь джоб, 1920×1080 — около десяти кадров. */
const BUDGET_PX = 24_000_000;
const cache = new Map<string, { bitmap: Promise<ImageBitmap>; px: number }>();
let total = 0;

/** PNG попытки `key` (payment_hash) → ImageBitmap; повторный вызов декодирования не запускает. */
export function frameBitmap(key: string, png: Uint8Array): Promise<ImageBitmap> {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key); // свежий — в конец очереди на вытеснение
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
        // ponytail: вытесненный кадр не закрываем (close) — его могут рисовать прямо сейчас; память вернёт сборщик
        cache.delete(k);
        total -= e.px;
      }
    },
    () => cache.delete(key),
  );
  return entry.bitmap;
}

/** Гистограмма яркости картинки (32 столбца, максимум 255): тот же расчёт, что у FrameColor. */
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
