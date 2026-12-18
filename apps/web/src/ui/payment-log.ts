import type { Shannons } from '@framemesh/protocol';
import { formatMetric as n, formatMs, formatPaid, workerLabel } from '../format.ts';
import type { Attempt } from '../state/job.ts';
import type { PaymentRow } from '../verify/logic.ts';

export interface LogLine {
  /** секунды от первого назначения в джобе, «0:12» */
  time: string;
  tag: 'PAID' | 'VERIFIED' | 'CB';
  main: string;
  sub: string;
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Строка Log для платёжной строки: тег PAID (вердикта ещё нет), VERIFIED (PASS) или CB (отказ с кодом). */
export function logLine(r: PaymentRow, frames: Record<number, Attempt[]>, price: Shannons | null): LogLine {
  const a = frames[r.k]?.find((x) => x.payment_hash && r.key === `${r.k}:${x.payment_hash}`);
  const t0 = Math.min(...Object.values(frames).flatMap((l) => l.map((x) => x.assigned_ts)));
  const tag = !r.verdict ? 'PAID' : r.verdict === 'PASS' ? 'VERIFIED' : 'CB';
  const who = `F${r.k} · ${workerLabel(r.worker)}`;
  const main = tag === 'PAID' ? `${who} paid` : tag === 'VERIFIED' ? `${who} verified` : `${who} ${r.verdict}`;
  const sub = [
    `${formatPaid(price, r.fee)} CKB`,
    r.payment_ms == null ? null : `${formatMs(r.payment_ms)} ms`,
    r.hashOk ? 'SHA-256 OK' : null,
    r.ssim == null ? null : `SSIM ${n(r.ssim)}`,
    r.tile == null ? null : `tile ${n(r.tile)}`,
  ].filter(Boolean).join(' · ');
  return { time: a ? clock(a.assigned_ts - t0 + (r.payment_ms ?? 0)) : '—', tag, main, sub };
}
