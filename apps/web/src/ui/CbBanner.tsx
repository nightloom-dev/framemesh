import { useState } from 'react';
import type { CbReason } from '@framemesh/protocol';
import { useJobSession } from '../session.tsx';
import { formatCkb, workerLabel } from '../format.ts';
import { lossParts } from './rogue.ts';
import { WarningIcon } from './icons.tsx';
import './cb-banner.css';

const SENT: Record<CbReason, string> = {
  SSIM_FAIL: 'sent the wrong image',
  TILE_FAIL: 'sent an upscaled frame',
  GCM_AUTH_FAIL: 'sent a wrong key',
  INVOICE_FAIL: 'sent an invalid invoice',
};

/** Selects the frame and scrolls to its cell (the cell may appear in this same render, so wait one animation frame). */
function showFrame(k: number, select: (k: number | null) => void) {
  select(k);
  requestAnimationFrame(() => document.querySelector(`[data-testid="frame-${k}"]`)?.scrollIntoView({ block: 'center' }));
}

export function CbBanner() {
  const { view, price, select } = useJobSession();
  const [dismissed, setDismissed] = useState(0); // how many trips are dismissed; a new trip brings the banner back
  const cb = view.breakers[view.breakers.length - 1];
  if (!cb || view.breakers.length <= dismissed) return null;
  const parts = lossParts(cb.loss, price);
  return (
    <section className="panel cb-banner" data-testid="cb-banner" data-reason={cb.reason} role="alert" data-surface>
      <div className="cb-text">
        <strong><WarningIcon /> Circuit breaker tripped</strong>
        <p>
          <span data-testid="cb-worker">{workerLabel(cb.worker)}</span> {SENT[cb.reason]} for F{cb.k} and is cut off.{' '}
          {cb.loss > 0 ? (
            <>
              You lost <span className="num" data-testid="cb-loss">{formatCkb(cb.loss)}</span> CKB
              {parts && <span className="num"> ({formatCkb(parts.worker)} to the worker, {formatCkb(parts.fee)} Hub fee)</span>}.
            </>
          ) : (
            <>Nothing was paid, <span className="num" data-testid="cb-loss">{formatCkb(cb.loss)}</span> CKB lost.</>
          )}{' '}
          The frame goes to another worker.
        </p>
      </div>
      <span className="cb-actions">
        <button type="button" data-testid="cb-show-frame" onClick={() => showFrame(cb.k, select)}>View evidence</button>
        <button type="button" className="quiet" data-testid="cb-dismiss" onClick={() => setDismissed(view.breakers.length)}>Dismiss</button>
      </span>
    </section>
  );
}
