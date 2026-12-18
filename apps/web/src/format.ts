// Общее форматирование для UI: суммы и хэши. Все области берут его отсюда, своих копий не заводят.
import type { Shannons } from '@framemesh/protocol';

/**
 * Сумма в CKB — ОДНА точность на всех экранах (SPEC §11, §15.6): ровно 2 знака после точки, округление
 * до ближайшего (половина — вверх): 15000000 → "0.15", 22500000 → "0.23", 0 → "0.00".
 * Ненулевая сумма меньше 0.005 не превращается в ноль: "<0.01" (отрицательная — ">-0.01").
 * Без единицы: «CKB» вызывающий пишет сам (обычно вторичным текстом). Табличные цифры — класс `.num`
 * на элементе с числом. Полное значение до shannon, если нужно, — `formatCkbExact` в `title`.
 */
export function formatCkb(shannons: Shannons): string {
  const s = Math.abs(Math.round(shannons));
  if (s > 0 && s < 500_000) return shannons < 0 ? '>-0.01' : '<0.01';
  const cents = Math.round(s / 1e6);
  return `${shannons < 0 && cents > 0 ? '-' : ''}${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** shannon → CKB без потери точности (для `title`): 15000000 → "0.15", 99984985000 → "999.84985". */
export function formatCkbExact(shannons: Shannons): string {
  const s = Math.abs(Math.round(shannons));
  const frac = String(s % 1e8).padStart(8, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${shannons < 0 ? '-' : ''}${Math.floor(s / 1e8)}.${frac}`;
}

/** @deprecated Одна точность на всех экранах — это `formatCkb`; `digits` больше не влияет. */
export const formatCkbShort: (shannons: Shannons, digits?: 2 | 4) => string = formatCkb;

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

/** Точное время для `title`: UTC до минуты, "2026-12-18 21:27Z". Вход — ISO-строка или мс; не дата — как есть. */
export function formatExact(input: string | number): string {
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? String(input) : `${d.toISOString().slice(0, 16).replace('T', ' ')}Z`;
}

/** @deprecated То же, что `formatExact`. */
export const formatUtcMinute = (iso: string): string => formatExact(iso);

/**
 * Относительное время для видимого текста (SPEC §11, §15.5): "just now" (меньше минуты, и будущее),
 * "4 min ago", "2 h ago", "3 d ago". Точное — `formatExact` в `title`. Не дата — как есть.
 */
export function formatRelative(input: string | number, now: number = Date.now()): string {
  const t = new Date(input).getTime();
  if (Number.isNaN(t)) return String(input);
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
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
