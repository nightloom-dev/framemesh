import type { Shannons } from '@framemesh/protocol';
import { formatClock, formatMs, formatPaid, workerLabel } from '../format.ts';
import type { Attempt } from '../state/job.ts';
import type { PaymentRow } from '../verify/logic.ts';
import { FAIL_TEXT } from './rogue.ts';

export interface LogLine {
  /** секунды от первого назначения в рендере, «0:12» */
  time: string;
  /** код строки (в разметке data-tag); на экране — словами в main, у CB и FAIL — знак ✕ */
  tag: 'PAID' | 'VERIFIED' | 'CB' | 'FAIL';
  main: string;
  sub: string;
}

/** Строка Log для платёжной строки: PAID (вердикта ещё нет), VERIFIED (PASS), CB (circuit breaker попытки), FAIL (прочий отказ: HASH_MISMATCH, расхождение). Время — от события, t0 — старт рендера или первое назначение. */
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
