// Общее форматирование для UI: суммы и хэши. Все области берут его отсюда, своих копий не заводят.
import type { Shannons } from '@framemesh/protocol';

/** shannon → CKB без потери точности: 15000000 → "0.15", 100000000 → "1.00", 99984985000 → "999.84985". */
export function formatCkb(shannons: Shannons): string {
  const s = Math.abs(Math.round(shannons));
  const frac = String(s % 1e8).padStart(8, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${shannons < 0 ? '-' : ''}${Math.floor(s / 1e8)}.${frac}`;
}

/**
 * Короткий вид для тесной вёрстки: не больше 4 знаков после запятой, отбрасывание без округления вверх.
 * `digits` — сколько знаков стоит всегда: 2 (хвостовые нули убраны) или 4 — для чисел, которые стоят в ряд
 * и должны читаться с одной точностью. Полное значение — в `title` (formatCkb).
 */
export function formatCkbShort(shannons: Shannons, digits: 2 | 4 = 2): string {
  const s = Math.abs(Math.round(shannons));
  const frac = String(s % 1e8).padStart(8, '0').slice(0, 4).replace(/0+$/, '').padEnd(digits, '0');
  return `${shannons < 0 ? '-' : ''}${Math.floor(s / 1e8)}.${frac}`;
}

/** "0x02ab…9f3c" — короткий вид хэша или node_id; короткие строки не трогает. */
export function shortHex(hex: string, head = 6, tail = 4): string {
  return hex.length <= head + tail + 1 ? hex : `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

/** Метрика (SSIM, tile score…) с тремя знаками; нет значения — «—». */
export const formatMetric = (v: number | null | undefined): string => (v == null ? '—' : v.toFixed(3));

/** Миллисекунды целыми: 11.734918000000022 → "12". */
export const formatMs = (ms: number): string => String(Math.round(ms));

/** Длительность до секунды: "53 s", "2 min 53 s", "2 min", "1 h 02 min". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

/** "2026-12-13 10:42Z" (UTC, до минуты); не дата — как есть. */
export function formatUtcMinute(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace('T', ' ')}Z`;
}

/** Размер файла: от 1 МБ — "1.5 MB", иначе целые "KB" (не меньше 1). */
export const formatSize = (b: number): string => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Имя воркера для UI: w1 -> "W1". */
export const workerLabel = (w: string): string => w.toUpperCase();

/** Оплачено за кадр: цена + комиссия; цены нет (Replay без манифеста, Live без JobInfo) — «—». */
export const formatPaid = (price: Shannons | null, fee: Shannons | undefined): string => (price == null ? '—' : formatCkb(price + (fee ?? 0)));

/** Итог по оплаченным кадрам: сколько, сумма Paid (цена + комиссия; цены нет — null) и сумма комиссии. */
export function paymentTotals(rows: { fee?: Shannons }[], price: Shannons | null): { frames: number; paid: Shannons | null; fee: Shannons } {
  const fee = rows.reduce((sum, r) => sum + (r.fee ?? 0), 0);
  return { frames: rows.length, paid: price == null ? null : price * rows.length + fee, fee };
}

/** Секунды как «0:12» (минуты:секунды). */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
