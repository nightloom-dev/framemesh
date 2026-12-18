import { useEffect, useRef, useState } from 'react';
import { WORKER_IDS, type Verdict, type WorkerId } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import { useJobSession } from '../session.tsx';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion, useFrameCheck, useFrameVerification } from '../verify/index.ts';
import { cellVerdict, mosaicPixels, progress, verdictMismatch } from '../verify/logic.ts';
import { applyFilter, GROUPS, GROUP_LABEL, groupCounts, latestK, plate, slots, type Filter, type Slot } from './frames.ts';
import { CheckIcon, CloseIcon } from './icons.tsx';
import './timeline.css';

const MOSAIC_W = 64;
const MOSAIC_H = 36;

/** Кадр на canvas: расшифрованный PNG после оплаты, до того — мозаика шифротекста. */
function useFrameCanvas(slot: Slot) {
  const { attempt } = slot;
  const check = useFrameCheck(attempt?.payment_hash);
  const canvas = useRef<HTMLCanvasElement>(null);
  const browser: Verdict | undefined = attempt?.preimage ? check?.result?.verdict : undefined;
  const png = attempt?.preimage ? check?.result?.png : undefined;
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
  return { canvas, check, browser };
}

function Cell({ slot, setFollow }: { slot: Slot; setFollow: (v: boolean) => void }) {
  const { selectedK, select } = useJobSession();
  const { k, attempt, past, state } = slot;
  const { canvas, check, browser } = useFrameCanvas(slot);
  const label = (
    <span className="label">
      <span>F{k}</span>
      {attempt && <span>{workerLabel(attempt.worker)}</span>}
    </span>
  );
  if (!attempt) {
    return (
      <div className="frame" data-testid={`slot-${k}`} data-state="queued" aria-label={`Frame ${k}, queued`}>
        <canvas width={MOSAIC_W} height={MOSAIC_H} />
        {label}
      </div>
    );
  }
  return (
    <button
      type="button"
      className="frame"
      data-testid={`frame-${k}`}
      data-state={state}
      data-verdict={browser ?? ''}
      data-selected={selectedK === k}
      aria-label={`Frame ${k}, ${GROUP_LABEL[slot.group].toLowerCase()}, ${workerLabel(attempt.worker)}`}
      onClick={() => (setFollow(false), select(k))}
    >
      <canvas ref={canvas} width={MOSAIC_W} height={MOSAIC_H} />
      <span className="mark" aria-hidden="true">
        {state === 'verified' ? <CheckIcon /> : state === 'failed' ? <CloseIcon /> : <span className="dot" />}
      </span>
      {label}
      {/* пометки лежат поверх нижнего края кадра и переносятся: клетка с отказом обычно той же высоты, что соседние */}
      <span className="notes">
        {slot.retried && <span className="retried" data-testid="retried-mark">Retried on another worker</span>}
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
        {state === 'failed' && <span className="fail">{cellVerdict(attempt, browser) ?? attempt.cb?.reason}</span>}
      </span>
    </button>
  );
}

/** Крупный кадр: выбранный или последний пришедший; плашка словами по состоянию. */
function Viewport({ slot }: { slot: Slot | undefined }) {
  if (!slot) return <div className="viewport" data-testid="viewport" data-state="empty" />;
  return <ViewportFrame key={slot.k} slot={slot} />;
}

function ViewportFrame({ slot }: { slot: Slot }) {
  const { canvas, browser } = useFrameCanvas(slot);
  const p = plate(slot, browser);
  return (
    <div className="viewport" data-testid="viewport" data-state={slot.state} data-k={slot.k}>
      <canvas ref={canvas} width={MOSAIC_W} height={MOSAIC_H} />
      <span className="no">F{slot.k}</span>
      <span className="chip" data-testid="viewport-chip" data-group={slot.group}>{p.chip}</span>
      {p.title && (
        <div className="plate" data-testid="viewport-plate">
          <strong>{p.title}</strong>
          <span>{p.sub}</span>
        </div>
      )}
    </div>
  );
}

export function Timeline() {
  const { view, totalFrames, selectedK } = useJobSession();
  useFrameVerification();
  useCheckVersion(); // прогресс и состояния зависят от браузерных вердиктов
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState<Filter>({ group: null, worker: null });
  useEffect(() => {
    if (selectedK !== null) setFollow(false); // выбор кадра (в том числе из баннера CB) снимает «Follow latest»
  }, [selectedK]);

  const { done, failed, total: seen } = progress(view.frames, (h) => checkStore.get(h));
  const total = totalFrames ?? seen;
  const all = slots(view.frames, total, (h) => checkStore.get(h));
  const counts = groupCounts(all);
  const group = filter.group && counts[filter.group] ? filter.group : null; // опустевший фильтр не прячет все кадры
  const shownK = follow || selectedK === null ? latestK(all) : selectedK;
  const shown = all.find((s) => s.k === shownK);
  const hasFrames = all.some((s) => s.attempt);
  return (
    <section className="panel timeline" data-testid="timeline" data-status={view.status ?? ''}>
      {hasFrames && (
        <>
          <div className="viewport-head">
            <button type="button" aria-pressed={follow} data-testid="follow-latest" onClick={() => setFollow(!follow)}>Follow latest</button>
          </div>
          <Viewport slot={shown} />
        </>
      )}
      <div className="frames-head">
        <h2>Frames</h2>
        <div className="chips" role="group" aria-label="Filter frames by state">
          <button type="button" aria-pressed={group === null} onClick={() => setFilter({ ...filter, group: null })}>All <span className="num">{all.length}</span></button>
          {GROUPS.filter((g) => counts[g] > 0).map((g) => (
            <button key={g} type="button" data-testid={`filter-${g}`} aria-pressed={group === g} onClick={() => setFilter({ ...filter, group: g })}>
              {GROUP_LABEL[g]} <span className="num">{counts[g]}</span>
            </button>
          ))}
        </div>
        <label className="worker-filter">
          Worker{' '}
          <select data-testid="filter-worker" value={filter.worker ?? ''} onChange={(e) => setFilter({ ...filter, worker: (e.target.value || null) as WorkerId | null })}>
            <option value="">All</option>
            {WORKER_IDS.map((w) => <option key={w} value={w}>{workerLabel(w)}</option>)}
          </select>
        </label>
      </div>
      <p className="progress">
        <span className="num" data-testid="job-progress" data-done={done} data-failed={failed} data-total={total}>
          {done} of {total} frames verified{failed > 0 && `, ${failed} could not be verified`}
        </span>
        {selectedK === null && hasFrames && <span>Select a frame to see its payment and checks</span>}
      </p>
      <div className="grid">
        {applyFilter(all, { ...filter, group }).map((s) => <Cell key={s.k} slot={s} setFollow={setFollow} />)}
      </div>
    </section>
  );
}
