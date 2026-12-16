import { hexToBytes, sha256, type Hex, type RgbaImage, type VerifyResult } from '@framemesh/protocol';
import type { Attempt } from '../state/job.ts';

/** Какую попытку показать: выбранную, если она есть, иначе актуальную (последнюю). */
export function shownAttempt(list: Attempt[], picked: number | null): number {
  return picked !== null && picked >= 0 && picked < list.length ? picked : list.length - 1;
}

/** sha256(preimage) === payment_hash; считает браузер. Мусорный hex — не совпало. */
export async function sha256Matches(preimage: Hex, payment_hash: Hex): Promise<boolean> {
  try {
    return (await sha256(hexToBytes(preimage))).toLowerCase() === payment_hash.toLowerCase();
  } catch {
    return false;
  }
}

/** Вырезает size×size RGBA с левым верхним углом (x, y); за краем кадра — прозрачные пиксели. */
export function cropRgba(img: RgbaImage, x: number, y: number, size: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  for (let row = 0; row < size; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= img.height) continue;
    const x0 = Math.max(0, x);
    const x1 = Math.min(img.width, x + size);
    if (x1 <= x0) continue;
    out.set(img.data.subarray((sy * img.width + x0) * 4, (sy * img.width + x1) * 4), (row * size + (x0 - x)) * 4);
  }
  return out;
}

/** Браузерный результат показываем только для оплаченной попытки (кэш живёт между проигрываниями). */
export function paidResult(a: Attempt | undefined, result: VerifyResult | undefined): VerifyResult | undefined {
  return a?.preimage ? result : undefined;
}

/** Escape закрывает панель. */
export const isEscape = (e: { key: string }): boolean => e.key === 'Escape';
