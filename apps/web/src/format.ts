// Shared UI formatting: amounts and hashes. Every area uses these, no local copies.
import type { Shannons } from '@framemesh/protocol';

/**
 * CKB amount with ONE precision on every screen (SPEC §11, §15.6): exactly 2 decimal places, rounded
 * to nearest (half up): 15000000 → "0.15", 22500000 → "0.23", 0 → "0.00".
 * A non-zero amount below 0.005 does not become zero: "<0.01" (negative: ">-0.01").
 * No unit: the caller writes "CKB" itself (usually as secondary text). Tabular digits: class `.num`
 * on the element holding the number. The full value down to shannon, if needed, is `formatCkbExact` in `title`.
 */
export function formatCkb(shannons: Shannons): string {
  const s = Math.abs(Math.round(shannons));
  if (s > 0 && s < 500_000) return shannons < 0 ? '>-0.01' : '<0.01';
  const cents = Math.round(s / 1e6);
  return `${shannons < 0 && cents > 0 ? '-' : ''}${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** shannon → CKB without loss of precision (for `title`): 15000000 → "0.15", 99984985000 → "999.84985". */
export function formatCkbExact(shannons: Shannons): string {
  const s = Math.abs(Math.round(shannons));
  const frac = String(s % 1e8).padStart(8, '0').replace(/0+$/, '').padEnd(2, '0');
  return `${shannons < 0 ? '-' : ''}${Math.floor(s / 1e8)}.${frac}`;
}

/** @deprecated One precision on every screen is `formatCkb`; `digits` no longer has any effect. */
export const formatCkbShort: (shannons: Shannons, digits?: 2 | 4) => string = formatCkb;

/** "0x02ab…9f3c": short form of a hash or node_id; short strings are left as is. */
export function shortHex(hex: string, head = 6, tail = 4): string {
  return hex.length <= head + tail + 1 ? hex : `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

/** Metric (SSIM, tile score…) with three decimals; no value → "—". */
export const formatMetric = (v: number | null | undefined): string => (v == null ? '—' : v.toFixed(3));

/** Milliseconds as an integer: 11.734918000000022 → "12". */
export const formatMs = (ms: number): string => String(Math.round(ms));

/** Duration to the second: "53 s", "2 min 53 s", "2 min", "1 h 02 min". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

/** Exact time for `title`: UTC to the minute, "2026-12-18 21:27Z". Input is an ISO string or ms; a non-date is returned as is. */
export function formatExact(input: string | number): string {
  const d = new Date(input);
  return Number.isNaN(d.getTime()) ? String(input) : `${d.toISOString().slice(0, 16).replace('T', ' ')}Z`;
}

/** @deprecated Same as `formatExact`. */
export const formatUtcMinute = (iso: string): string => formatExact(iso);

/**
 * Relative time for visible text (SPEC §11, §15.5): "just now" (under a minute, and the future),
 * "4 min ago", "2 h ago", "3 d ago". Exact time goes in `title` via `formatExact`. A non-date is returned as is.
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

/** File size: "1.5 MB" from 1 MB up, otherwise whole "KB" (at least 1). */
export const formatSize = (b: number): string => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Worker name for the UI: w1 -> "W1". */
export const workerLabel = (w: string): string => w.toUpperCase();

/** Paid per frame: price + fee; no price (Replay without a manifest, Live without JobInfo) → "—". */
export const formatPaid = (price: Shannons | null, fee: Shannons | undefined): string => (price == null ? '—' : formatCkb(price + (fee ?? 0)));

/** Totals over paid frames: count, Paid sum (price + fee; null without a price) and fee sum. */
export function paymentTotals(rows: { fee?: Shannons }[], price: Shannons | null): { frames: number; paid: Shannons | null; fee: Shannons } {
  const fee = rows.reduce((sum, r) => sum + (r.fee ?? 0), 0);
  return { frames: rows.length, paid: price == null ? null : price * rows.length + fee, fee };
}

/** Seconds as "0:12" (minutes:seconds). */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
