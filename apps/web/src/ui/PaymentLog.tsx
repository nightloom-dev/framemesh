import { useJobSession } from '../session.tsx';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion } from '../verify/index.ts';
import { paymentRows } from '../verify/logic.ts';
import './payment-log.css';
import { formatMetric as n, formatCkb, formatMs, formatPaid, paymentTotals, workerLabel } from '../format.ts';

export function PaymentLog() {
  const { view, price, select } = useJobSession();
  useCheckVersion();
  const rows = paymentRows(view.frames, (h) => checkStore.get(h)?.result);
  const t = paymentTotals(rows, price);
  return (
    <section className="panel area-payment-log payment-log" data-testid="payment-log" data-status={view.status ?? ''}>
      <h2>Payments</h2>
      {rows.length === 0 ? (
        <p>Payments appear here as frames are paid</p>
      ) : (
        <>
          <table className="num">
            <thead>
              <tr><th>Frame</th><th>Worker</th><th>Hub fee, CKB</th><th>Paid, CKB</th><th>Time, ms</th><th>Proof</th><th>SSIM</th><th>Tile score</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} data-testid="payment-row" data-k={r.k} data-verdict={r.verdict ?? ''} onClick={() => select(r.k)}>
                  <td><button type="button" onClick={(e) => { e.stopPropagation(); select(r.k); }}>{r.k}</button></td>
                  <td>{workerLabel(r.worker)}</td>
                  <td>{r.ckb}</td>
                  <td data-testid="paid">{formatPaid(price, r.fee)}</td>
                  <td>{r.payment_ms == null ? '-' : formatMs(r.payment_ms)}</td>
                  <td className={r.verdict && r.verdict !== 'PASS' ? 'bad' : r.hashOk ? 'ok' : ''}>
                    {r.verdict && r.verdict !== 'PASS' ? r.verdict : r.hashOk ? 'SHA-256 OK' : '...'}
                  </td>
                  <td>{n(r.ssim)}</td>
                  <td>{n(r.tile)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="totals num" data-testid="payment-totals">
            {t.frames} frames paid, {t.paid == null ? '-' : formatCkb(t.paid)} CKB total, {formatCkb(t.fee)} CKB hub fees
          </p>
        </>
      )}
    </section>
  );
}
