import { useEffect, useRef } from 'react';
import type { Verdict } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import { useJobSession } from '../session.tsx';
import type { Attempt } from '../state/job.ts';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion, useFrameCheck, useFrameVerification } from '../verify/index.ts';
import { cellState, cellVerdict, mosaicPixels, progress, verdictMismatch } from '../verify/logic.ts';
import './timeline.css';

const MOSAIC_W = 64;
const MOSAIC_H = 36;

function Cell({ k, attempt, past }: { k: number; attempt: Attempt; past: Attempt[] }) {
  const { selectedK, select } = useJobSession();
  const check = useFrameCheck(attempt.payment_hash);
  const canvas = useRef<HTMLCanvasElement>(null);
  const browser: Verdict | undefined = attempt.preimage ? check?.result?.verdict : undefined;
  const state = cellState(attempt, browser);
  const verdict = cellVerdict(attempt, browser);
  const png = attempt.preimage ? check?.result?.png : undefined;
  const blob = check?.blob;

  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    let live = true;
    if (png) {
      createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' })).then((bmp) => {
        if (!live) return;
        c.width = bmp.width;
        c.height = bmp.height;
        ctx.drawImage(bmp, 0, 0);
      }, () => {});
    } else if (blob) {
      c.width = MOSAIC_W;
      c.height = MOSAIC_H;
      ctx.putImageData(new ImageData(mosaicPixels(blob, MOSAIC_W, MOSAIC_H) as ImageData['data'], MOSAIC_W, MOSAIC_H), 0, 0);
    }
    return () => {
      live = false;
    };
  }, [png, blob]);

  return (
    <button
      type="button"
      className="frame"
      data-testid={`frame-${k}`}
      data-state={state}
      data-verdict={browser ?? ''}
      data-selected={selectedK === k}
      onClick={() => select(k)}
    >
      <canvas ref={canvas} width={MOSAIC_W} height={MOSAIC_H} />
      <span className="label">
        <span>#{k}</span>
        <span>{workerLabel(attempt.worker)}</span>
      </span>
      {/* пометки лежат поверх нижнего края кадра и переносятся: клетка с отказом обычно той же высоты, что соседние */}
      <span className="notes">
        {verdictMismatch(browser, attempt.verdict) && (
          <span className="verdict-mismatch" data-testid="verdict-mismatch" title={`Mismatch: browser ${browser}, server ${attempt.verdict}`}>
            Mismatch: browser {browser}, server {attempt.verdict}
          </span>
        )}
        {past.map((p, i) => {
          // причина: сначала браузерный вердикт, потом серверный
          const reason = cellVerdict(p, p.payment_hash ? checkStore.get(p.payment_hash)?.result?.verdict : undefined) ?? p.cb?.reason ?? 'FAILED';
          return (
            <span key={i} className="fail" data-testid="attempt-fail" data-reason={reason} title={`${workerLabel(p.worker)}: ${reason}`}>
              {workerLabel(p.worker)}: {reason}
            </span>
          );
        })}
        {check?.error && !browser && (
          <span className="fail" data-testid="frame-error" title={`cannot verify: ${check.error}`}>cannot verify: {check.error}</span>
        )}
        {state === 'failed' && <span className="fail">{verdict ?? attempt.cb?.reason}</span>}
      </span>
    </button>
  );
}

export function Timeline() {
  const { view, totalFrames, selectedK } = useJobSession();
  useFrameVerification();
  useCheckVersion(); // прогресс зависит от браузерных вердиктов
  const { done, failed, total: seen } = progress(view.frames, (h) => checkStore.get(h));
  const total = totalFrames ?? seen;
  const ks = Object.keys(view.frames).map(Number).sort((a, b) => a - b);
  return (
    <section className="panel timeline" data-testid="timeline" data-status={view.status ?? ''}>
      <h2>Timeline</h2>
      <p className="progress">
        <span className="num" data-testid="job-progress" data-done={done} data-failed={failed} data-total={total}>
          {done} of {total} frames verified{failed > 0 && `, ${failed} could not be verified`}
        </span>
        {selectedK === null && ks.length > 0 && <span>Select a frame to see its payment and checks</span>}
      </p>
      <div className="grid">
        {ks.map((k) => (
          <Cell key={k} k={k} attempt={view.frames[k]!.at(-1)!} past={view.frames[k]!.slice(0, -1)} />
        ))}
      </div>
    </section>
  );
}
