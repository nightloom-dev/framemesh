import { Fragment, useState } from 'react';
import { useJobSession } from '../session.tsx';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion } from '../verify/index.ts';
import { paymentRows } from '../verify/logic.ts';
import './payment-log.css';
import { logLine } from './payment-log.ts';
import { PAYMENTS_SHOWN, paymentsFold } from './controls.ts';

export function PaymentLog() {
  const { view, price, select, selectedK } = useJobSession();
  const [all, setAll] = useState(false);
  useCheckVersion();
  const rows = paymentRows(view.frames, (h) => checkStore.get(h)?.result);
  const fold = paymentsFold(rows.length, view.status);
  const folded = (i: number) => fold !== null && !all && i >= fold;
  // first row of the selected frame beyond the collapsed part: a gap goes before it so it doesn't read as the next row in order
  const firstExtra = rows.findIndex((r, i) => folded(i) && r.k === selectedK);
  return (
    <section className="panel payment-log" data-testid="payment-log" data-status={view.status ?? ''}>
      <h2 className="sr-only">Payment log</h2>
      {rows.length === 0 ? (
        <p className="muted">Payments appear here as frames are paid.</p>
      ) : (
        <>
          <table className="table num">
            <tbody>
              {rows.map((r, i) => {
                const current = r.k === selectedK;
                const l = logLine(r, view.frames, price, view.started_ts);
                const bad = l.tag === 'CB' || l.tag === 'FAIL';
                return (
                  // collapsed rows stay in the DOM: the payment count does not depend on whether the list is expanded;
                  // the selected frame's row stays visible in the collapsed list too: it links the log to the frame grid and Inspector
                  <Fragment key={r.key}>
                    {i === firstExtra && <tr className="gap" aria-hidden="true"><td colSpan={2}>…</td></tr>}
                    <tr hidden={folded(i) && !current} aria-current={current ? 'true' : undefined} data-testid="payment-row" data-k={r.k} data-verdict={r.verdict ?? ''} data-tag={l.tag} onClick={() => select(r.k)}>
                      <td className="time">{l.time}</td>
                      <td>
                        <button type="button" className="ev-main" onClick={(e) => { e.stopPropagation(); select(r.k); }}>
                          {bad && <span className="mark" aria-hidden="true">✕ </span>}{l.main}
                        </button>
                        <span className="ev-sub" data-testid="paid">{l.sub}</span>
                      </td>
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {fold !== null && (
            <button type="button" className="raised show-all" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? `Show first ${PAYMENTS_SHOWN}` : `Show all ${rows.length} payments`}
            </button>
          )}
        </>
      )}
    </section>
  );
}
