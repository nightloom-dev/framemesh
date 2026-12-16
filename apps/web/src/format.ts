// Общее форматирование для UI: суммы и хэши. Все области берут его отсюда, своих копий не заводят.
import type { Shannons } from '@framemesh/protocol';

/** shannon → CKB без потери точности: 15000000 → "0.15", 100000000 → "1.00", 99984985000 → "999.84985". */
export function formatCkb(shannons: Shannons): string {
  const s = Math.abs(Math.round(shannons));
  const frac = String(s % 1e8).padStart(8, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${shannons < 0 ? '-' : ''}${Math.floor(s / 1e8)}.${frac}`;
}

/** Короткий вид для тесной вёрстки: не больше 4 знаков после запятой, отбрасывание без округления вверх. Полное значение — в `title` (formatCkb). */
export function formatCkbShort(shannons: Shannons): string {
  const s = Math.abs(Math.round(shannons));
  const frac = String(s % 1e8).padStart(8, '0').slice(0, 4).replace(/0+$/, '').padEnd(2, '0');
  return `${shannons < 0 ? '-' : ''}${Math.floor(s / 1e8)}.${frac}`;
}

/** "0x02ab…9f3c" — короткий вид хэша или node_id; короткие строки не трогает. */
export function shortHex(hex: string, head = 6, tail = 4): string {
  return hex.length <= head + tail + 1 ? hex : `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

/** Метрика (SSIM, tile score…) с тремя знаками; нет значения — "-". */
export const formatMetric = (v: number | null | undefined): string => (v == null ? '-' : v.toFixed(3));

/** Миллисекунды целыми: 11.734918000000022 → "12". */
export const formatMs = (ms: number): string => String(Math.round(ms));

/** Имя воркера для UI: w1 -> "W1". */
export const workerLabel = (w: string): string => w.toUpperCase();

/** Оплачено за кадр: цена + комиссия; цены нет (Replay без манифеста, Live без JobInfo) — "-". */
export const formatPaid = (price: Shannons | null, fee: Shannons | undefined): string => (price == null ? '-' : formatCkb(price + (fee ?? 0)));

/** Итог по оплаченным кадрам: сколько, сумма Paid (цена + комиссия; цены нет — null) и сумма комиссии. */
export function paymentTotals(rows: { fee?: Shannons }[], price: Shannons | null): { frames: number; paid: Shannons | null; fee: Shannons } {
  const fee = rows.reduce((sum, r) => sum + (r.fee ?? 0), 0);
  return { frames: rows.length, paid: price == null ? null : price * rows.length + fee, fee };
}
