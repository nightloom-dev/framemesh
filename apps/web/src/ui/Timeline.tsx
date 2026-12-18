import { useEffect, useRef, useState } from 'react';
import { WORKER_IDS, type Verdict, type WorkerId } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import { usePlayhead } from '../light/index.ts';
import { useJobSession } from '../session.tsx';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion, useFrameCheck, useFrameVerification } from '../verify/index.ts';
import { cellVerdict, progress, verdictMismatch } from '../verify/logic.ts';
import { Barcode } from './Barcode.tsx';
import { frameBitmap } from './bitmaps.ts';
import { applyFilter, GROUPS, GROUP_LABEL, groupCounts, latestK, slots, type Filter, type Slot } from './frames.ts';
import { CloseIcon } from './icons.tsx';
import { useLightFeed } from './light-feed.ts';
import { Viewport } from './Viewport.tsx';
import './timeline.css';

/** Thumbnail width: a grid cell doesn't need the full frame. */
const THUMB_W = 256;

/** Canvas thumbnail: the decrypted PNG after payment; until then the niche shows grain (CSS). */
function useCellCanvas(slot: Slot) {
  const { attempt } = slot;
  const hash = attempt?.payment_hash;
  const check = useFrameCheck(hash);
  const canvas = useRef<HTMLCanvasElement>(null);
  const browser: Verdict | undefined = attempt?.preimage ? check?.result?.verdict : undefined;
  const png = attempt?.preimage ? check?.result?.png : undefined;
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    let live = true;
    if (png && hash) {
      frameBitmap(hash, png).then((bmp) => {
        const ctx = c.getContext('2d');
        if (!live || !ctx) return;
        const scale = Math.min(1, THUMB_W / bmp.width);
        c.width = Math.round(bmp.width * scale);
        c.height = Math.round(bmp.height * scale);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, 0, 0, c.width, c.height);
        c.dataset.drawn = 'true'; // image is in place: CSS fades it in from the grain
      }, () => {});
    }
    return () => {
      live = false;
    };
  }, [png, hash]);
  return { canvas, check, browser };
}

function Cell({ slot, setFollow }: { slot: Slot; setFollow: (v: boolean) => void }) {
  const { selectedK, select } = useJobSession();
  const { k, attempt, past, state } = slot;
  const { canvas, check, browser } = useCellCanvas(slot);
  const label = (
    <span className="label">
      <span>F{k}</span>
      {attempt && <span>{workerLabel(attempt.worker)}</span>}
    </span>
  );
  if (!attempt) {
    return (
      <div className="frame" data-testid={`slot-${k}`} data-state="queued" aria-label={`Frame ${k}, queued`}>
        <span className="shot inset" />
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
      <span className="shot inset-over">
        <canvas ref={canvas} width={64} height={36} />
      </span>
      {state === 'failed' && <span className="mark" aria-hidden="true"><CloseIcon /></span>}
      {label}
      {/* marks sit over the frame's bottom edge and wrap: a rejected cell usually keeps the height of adjacent cells */}
      <span className="notes">
        {slot.retried && <span className="retried" data-testid="retried-mark">Retried on another worker</span>}
        {verdictMismatch(browser, attempt.verdict) && (
          <span className="verdict-mismatch" data-testid="verdict-mismatch" title={`Mismatch: browser ${browser}, server ${attempt.verdict}`}>
            Mismatch: browser {browser}, server {attempt.verdict}
          </span>
        )}
        {past.map((p, i) => {
          // reason: browser verdict first, then the server one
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

export function Timeline() {
  const { view, totalFrames, selectedK, select } = useJobSession();
  useFrameVerification();
  useCheckVersion(); // progress and states depend on browser verdicts
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState<Filter>({ group: null, worker: null });
  useEffect(() => {
    if (selectedK !== null) setFollow(false); // selecting a frame (including from the CB banner) turns off "Follow latest"
  }, [selectedK]);

  const { done, failed, total: seen } = progress(view.frames, (h) => checkStore.get(h));
  const total = totalFrames ?? seen;
  const all = slots(view.frames, total, (h) => checkStore.get(h));
  useLightFeed(all);
  const playhead = usePlayhead();
  const counts = groupCounts(all);
  const group = filter.group && counts[filter.group] ? filter.group : null; // a filter that became empty doesn't hide all frames
  // the playhead (pointer on the barcode) takes precedence over selection and "Follow latest"
  const shownK = playhead ?? (follow || selectedK === null ? latestK(all) : selectedK);
  const shown = all.find((s) => s.k === shownK);
  const label = `${done} of ${total} frames verified${failed > 0 ? `, ${failed} rejected` : ''}`;
  return (
    <section className="timeline" data-testid="timeline" data-status={view.status ?? ''}>
      <div className="stage panel" data-surface>
        <h2 className="sr-only">Viewport</h2>
        <Viewport slot={shown}>
          <Barcode all={all} shownK={shownK} label={label} live={view.status === 'running' && !view.done} onPick={(k) => (setFollow(false), select(k))} />
          {/* the counter is Studio's main element; the frame count is shown nowhere else */}
          <p className="counter" data-testid="job-progress" data-done={done} data-failed={failed} data-total={total}>
            <span className="count main num">{done} / {total}</span>
            <span>frames verified{failed > 0 && <span className="num">, {failed} rejected</span>}</span>
          </p>
        </Viewport>
      </div>
      <div className="frames panel" data-surface>
        <div className="frames-head">
          <h2>Frames</h2>
          <div className="chips segmented" role="group" aria-label="Filter frames by state">
            <button type="button" aria-pressed={group === null} onClick={() => setFilter({ ...filter, group: null })}>All</button>
            {GROUPS.filter((g) => counts[g] > 0).map((g) => (
              <button key={g} type="button" data-testid={`filter-${g}`} aria-pressed={group === g} onClick={() => setFilter({ ...filter, group: g })}>
                {GROUP_LABEL[g]}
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
          <button type="button" className="follow" aria-pressed={follow} data-testid="follow-latest" onClick={() => setFollow(!follow)}>Follow latest</button>
        </div>
        <div className="grid">
          {applyFilter(all, { ...filter, group }).map((s) => <Cell key={s.k} slot={s} setFollow={setFollow} />)}
        </div>
      </div>
    </section>
  );
}
