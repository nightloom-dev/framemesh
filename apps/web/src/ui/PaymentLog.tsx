import { useState } from 'react';
import { useJobSession } from '../session.tsx';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion } from '../verify/index.ts';
import { paymentRows } from '../verify/logic.ts';
import './payment-log.css';
import { formatMetric as n, formatCkb, formatMs, formatPaid, paymentTotals, workerLabel } from '../format.ts';

/** Сколько строк видно, пока список не раскрыт; короткий «хвост» (до пяти строк) не прячем. */
const SHOWN = 10;
const TAIL = 5;

export function PaymentLog() {
  const { view, price, select } = useJobSession();
  const [all, setAll] = useState(false);
  useCheckVersion();
  const rows = paymentRows(view.frames, (h) => checkStore.get(h)?.result);
  const t = paymentTotals(rows, price);
  const long = rows.length > SHOWN + TAIL;
  return (
    <section className="panel payment-log" data-testid="payment-log" data-status={view.status ?? ''}>
      <h2>Payments</h2>
      {rows.length === 0 ? (
        <p className="muted">Payments appear here as frames are paid.</p>
      ) : (
        <>
          <div className="table-scroll">
            <table className="table num">
              <thead>
                <tr><th>Frame</th><th>Worker</th><th className="r wide">Hub fee, CKB</th><th className="r">Paid, CKB</th><th className="r wide">Time, ms</th><th>Proof</th><th className="r wide">SSIM</th><th className="r wide">Tile score</th></tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  // свёрнутые строки остаются в DOM: счёт оплат не зависит от того, раскрыт ли список
                  <tr key={r.key} hidden={long && !all && i >= SHOWN} data-testid="payment-row" data-k={r.k} data-verdict={r.verdict ?? ''} onClick={() => select(r.k)}>
                    <td><button type="button" onClick={(e) => { e.stopPropagation(); select(r.k); }}>{r.k}</button></td>
                    <td>{workerLabel(r.worker)}</td>
                    <td className="r wide">{r.ckb}</td>
                    <td className="r" data-testid="paid">{formatPaid(price, r.fee)}</td>
                    <td className="r wide">{r.payment_ms == null ? '—' : formatMs(r.payment_ms)}</td>
                    <td className={r.verdict && r.verdict !== 'PASS' ? 'bad' : undefined}>
                      {r.verdict && r.verdict !== 'PASS' ? r.verdict : r.hashOk ? 'SHA-256 OK' : '…'}
                    </td>
                    <td className="r wide">{n(r.ssim)}</td>
                    <td className="r wide">{n(r.tile)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr data-testid="payment-totals">
                  <td colSpan={2}>{t.frames} {t.frames === 1 ? 'payment' : 'payments'}</td>
                  <td className="r wide">{formatCkb(t.fee)}</td>
                  <td className="r">{t.paid == null ? '—' : formatCkb(t.paid)}</td>
                  <td className="wide" /><td /><td className="wide" /><td className="wide" />
                </tr>
              </tfoot>
            </table>
          </div>
          {long && (
            <button type="button" className="show-all" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? `Show first ${SHOWN}` : `Show all ${rows.length} payments`}
            </button>
          )}
        </>
      )}
    </section>
  );
}
