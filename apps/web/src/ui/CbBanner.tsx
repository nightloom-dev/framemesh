import { useJobSession } from '../session.tsx';
import { formatCkb, formatCkbShort, workerLabel } from '../format.ts';
import { CB_REASON_TEXT, lossParts } from './rogue.ts';
import './cb-banner.css';

/** Выбирает кадр и прокручивает к его клетке (клетка может появиться в этом же рендере — ждём кадр). */
function showFrame(k: number, select: (k: number | null) => void) {
  select(k);
  requestAnimationFrame(() => document.querySelector(`[data-testid="frame-${k}"]`)?.scrollIntoView({ block: 'center' }));
}

export function CbBanner() {
  const { view, price, select } = useJobSession();
  const cb = view.breakers[view.breakers.length - 1];
  if (!cb) return null;
  const parts = lossParts(cb.loss, price);
  return (
    <section className="panel cb-banner" data-testid="cb-banner" data-reason={cb.reason} role="alert">
      <div className="cb-text">
        <strong>Circuit breaker: <span className="cb-reason">{CB_REASON_TEXT[cb.reason]}</span></strong>
        <p>
          Worker <span data-testid="cb-worker">{workerLabel(cb.worker)}</span> was cut off; frame #{cb.k} was returned to the queue.{' '}
          Loss <span className="num" data-testid="cb-loss">{formatCkb(cb.loss)}</span> CKB
          {parts && <span className="num">: {formatCkbShort(parts.worker, 4)} paid to the worker, {formatCkbShort(parts.fee, 4)} Hub fee</span>}.
        </p>
      </div>
      <button type="button" data-testid="cb-show-frame" onClick={() => showFrame(cb.k, select)}>Show frame #{cb.k}</button>
    </section>
  );
}
