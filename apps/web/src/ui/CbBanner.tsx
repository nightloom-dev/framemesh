import { useJobSession } from '../session.tsx';
import { formatCkb, workerLabel } from '../format.ts';
import { CB_REASON_TEXT } from './rogue.ts';
import './cb-banner.css';

export function CbBanner() {
  const { view } = useJobSession();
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
    </section>
  );
}
