import { useState } from 'react';
import type { CbReason } from '@framemesh/protocol';
import { useJobSession } from '../session.tsx';
import { formatCkb, formatCkbShort, workerLabel } from '../format.ts';
import { lossParts } from './rogue.ts';
import { WarningIcon } from './icons.tsx';
import './cb-banner.css';

const SENT: Record<CbReason, string> = {
  SSIM_FAIL: 'sent the wrong image',
  TILE_FAIL: 'sent an upscaled frame',
  GCM_AUTH_FAIL: 'sent a wrong key',
  INVOICE_FAIL: 'sent an invalid invoice',
};

/** Выбирает кадр и прокручивает к его клетке (клетка может появиться в этом же рендере — ждём кадр). */
function showFrame(k: number, select: (k: number | null) => void) {
  select(k);
  requestAnimationFrame(() => document.querySelector(`[data-testid="frame-${k}"]`)?.scrollIntoView({ block: 'center' }));
}

export function CbBanner() {
  const { view, price, select } = useJobSession();
  const [dismissed, setDismissed] = useState(0); // сколько срабатываний скрыто; новое срабатывание баннер возвращает
  const cb = view.breakers[view.breakers.length - 1];
  if (!cb || view.breakers.length <= dismissed) return null;
  const parts = lossParts(cb.loss, price);
  return (
    <section className="panel cb-banner" data-testid="cb-banner" data-reason={cb.reason} role="alert">
      <div className="cb-text">
        <strong><WarningIcon /> Circuit breaker tripped</strong>
        <p>
          <span data-testid="cb-worker">{workerLabel(cb.worker)}</span> {SENT[cb.reason]} for F{cb.k} and is cut off.{' '}
          {cb.loss > 0 ? (
            <>
              You lost <span className="num" data-testid="cb-loss">{formatCkb(cb.loss)}</span> CKB
              {parts && <span className="num"> ({formatCkbShort(parts.worker, 4)} to the worker, {formatCkbShort(parts.fee, 4)} Hub fee)</span>}.
            </>
          ) : (
            <>Nothing was paid, <span className="num" data-testid="cb-loss">{formatCkb(cb.loss)}</span> CKB lost.</>
          )}{' '}
          The frame goes to another worker.
        </p>
      </div>
      <span className="cb-actions">
        <button type="button" data-testid="cb-show-frame" onClick={() => showFrame(cb.k, select)}>View evidence</button>
        <button type="button" data-testid="cb-dismiss" onClick={() => setDismissed(view.breakers.length)}>Dismiss</button>
      </span>
    </section>
  );
}
