import type { Shannons } from '@framemesh/protocol';
import { formatClock, formatMetric as n, formatMs, formatPaid, workerLabel } from '../format.ts';
import type { Attempt } from '../state/job.ts';
import type { PaymentRow } from '../verify/logic.ts';

export interface LogLine {
  /** секунды от первого назначения в джобе, «0:12» */
  time: string;
  tag: 'PAID' | 'VERIFIED' | 'CB' | 'FAIL';
  main: string;
  sub: string;
}

/** Строка Log для платёжной строки: PAID (вердикта ещё нет), VERIFIED (PASS), CB (circuit breaker попытки), FAIL (прочий отказ: HASH_MISMATCH, расхождение). Время — от события, t0 — старт джоба или первое назначение. */
export function logLine(r: PaymentRow, frames: Record<number, Attempt[]>, price: Shannons | null, startedTs: number | null = null): LogLine {
  const a = frames[r.k]?.find((x) => x.payment_hash && r.key === `${r.k}:${x.payment_hash}`);
  const t0 = startedTs ?? Math.min(...Object.values(frames).flatMap((l) => l.map((x) => x.assigned_ts)));
  const tag = !r.verdict ? 'PAID' : r.verdict === 'PASS' ? 'VERIFIED' : a?.cb ? 'CB' : 'FAIL';
  const at = tag === 'CB' ? (a?.cb_ts ?? a?.verified_ts) : tag === 'PAID' ? a?.paid_ts : (a?.verified_ts ?? a?.paid_ts);
  const who = `F${r.k} · ${workerLabel(r.worker)}`;
  const main = tag === 'PAID' ? `${who} paid` : tag === 'VERIFIED' ? `${who} verified` : `${who} ${r.verdict}`;
  const sub = [
    `${formatPaid(price, r.fee)} CKB`,
    r.payment_ms == null ? null : `${formatMs(r.payment_ms)} ms`,
    r.hashOk ? 'SHA-256 OK' : null,
    r.ssim == null ? null : `SSIM ${n(r.ssim)}`,
    r.tile == null ? null : `tile ${n(r.tile)}`,
  ].filter(Boolean).join(' · ');
  return { time: at === undefined ? '—' : formatClock(at - t0), tag, main, sub };
}
