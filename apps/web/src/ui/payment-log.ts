import type { Shannons } from '@framemesh/protocol';
import { formatClock, formatMs, formatPaid, workerLabel } from '../format.ts';
import type { Attempt } from '../state/job.ts';
import type { PaymentRow } from '../verify/logic.ts';
import { FAIL_TEXT } from './rogue.ts';

export interface LogLine {
  /** seconds since the first assignment in the render, "0:12" */
  time: string;
  /** row code (data-tag in markup); on screen it is words in main, with a ✕ mark for CB and FAIL */
  tag: 'PAID' | 'VERIFIED' | 'CB' | 'FAIL';
  main: string;
  sub: string;
}

/** Log row for a payment row: PAID (no verdict yet), VERIFIED (PASS), CB (circuit breaker on the attempt), FAIL (other rejection: HASH_MISMATCH, mismatch). Time comes from the event; t0 is the render start or the first assignment. */
export function logLine(r: PaymentRow, frames: Record<number, Attempt[]>, price: Shannons | null, startedTs: number | null = null): LogLine {
  const a = frames[r.k]?.find((x) => x.payment_hash && r.key === `${r.k}:${x.payment_hash}`);
  const t0 = startedTs ?? Math.min(...Object.values(frames).flatMap((l) => l.map((x) => x.assigned_ts)));
  const tag = !r.verdict ? 'PAID' : r.verdict === 'PASS' ? 'VERIFIED' : a?.cb ? 'CB' : 'FAIL';
  const at = tag === 'CB' ? (a?.cb_ts ?? a?.verified_ts) : tag === 'PAID' ? a?.paid_ts : (a?.verified_ts ?? a?.paid_ts);
  const who = `F${r.k} · ${workerLabel(r.worker)}`;
  const why = FAIL_TEXT[r.verdict as keyof typeof FAIL_TEXT] ?? r.verdict;
  const main = tag === 'PAID' ? `${who} paid` : tag === 'VERIFIED' ? `${who} verified` : tag === 'CB' ? `${who} cut off: ${why}` : `${who} failed: ${why}`;
  const sub = [price == null ? null : `${formatPaid(price, r.fee)} CKB`, r.payment_ms == null ? null : `${formatMs(r.payment_ms)} ms`].filter(Boolean).join(' · ');
  return { time: at === undefined ? '—' : formatClock(at - t0), tag, main, sub };
}
