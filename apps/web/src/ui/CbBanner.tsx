import { useJobSession } from '../session.tsx';
import { formatCkb, workerLabel } from '../format.ts';
import { CB_REASON_TEXT } from './rogue.ts';
import './cb-banner.css';

/** Выбирает кадр и прокручивает к его клетке (клетка может появиться в этом же рендере — ждём кадр). */
function showFrame(k: number, select: (k: number | null) => void) {
  select(k);
  requestAnimationFrame(() => document.querySelector(`[data-testid="frame-${k}"]`)?.scrollIntoView({ block: 'center' }));
}

export function CbBanner() {
  const { view, select } = useJobSession();
  const cb = view.breakers[view.breakers.length - 1];
  if (!cb) return null;
  return (
    <section className="panel area-cb-banner cb-banner" data-testid="cb-banner" data-reason={cb.reason} role="alert">
      <strong>Circuit breaker</strong>
      <span className="cb-reason">{CB_REASON_TEXT[cb.reason]}</span>
      <span>
        worker <span data-testid="cb-worker">{workerLabel(cb.worker)}</span> cut off
      </span>
      <span>
        loss <span className="num" data-testid="cb-loss">{formatCkb(cb.loss)}</span> CKB
      </span>
      <button type="button" data-testid="cb-show-frame" onClick={() => showFrame(cb.k, select)}>Show frame #{cb.k}</button>
    </section>
  );
}
