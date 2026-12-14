import { useJobSession } from '../session.tsx';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion } from '../verify/index.ts';
import { paymentRows } from '../verify/logic.ts';
import './payment-log.css';
import { formatMetric as n, formatMs, formatPaid } from '../format.ts';

export function PaymentLog() {
  const { view, price } = useJobSession();
  useCheckVersion();
  const rows = paymentRows(view.frames, (h) => checkStore.get(h)?.result);
  const fee = (r: (typeof rows)[number]) => view.frames[r.k]?.find((a) => r.key === `${r.k}:${a.payment_hash}`)?.fee;
  return (
    <section className="panel area-payment-log payment-log" data-testid="payment-log" data-status={view.status ?? ''}>
      <h2>Payments</h2>
      <table className="num">
        <thead>
          <tr><th>k</th><th>Worker</th><th>Fee, CKB</th><th>Paid, CKB</th><th>ms</th><th>Hash</th><th>SSIM</th><th>Tile</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} data-testid="payment-row" data-k={r.k} data-verdict={r.verdict ?? ''}>
              <td>{r.k}</td>
              <td>{r.worker}</td>
              <td>{r.ckb}</td>
              <td data-testid="paid">{formatPaid(price, fee(r))}</td>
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
    </section>
  );
}
