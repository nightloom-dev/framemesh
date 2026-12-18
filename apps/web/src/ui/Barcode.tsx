import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { css } from '../light/color.ts';
import { light, useLightVersion } from '../light/index.ts';
import { useFrameCheck } from '../verify/index.ts';
import { frameBitmap } from './bitmaps.ts';
import { barHeights, lastTs, type Slot } from './frames.ts';

const frameAt = (e: PointerEvent | MouseEvent): number | null => {
  const k = e.target instanceof HTMLElement ? e.target.dataset.k : undefined;
  return k === undefined ? null : Number(k);
};

/**
 * The job's clock: the latest event time, advanced by wall time while a frame is rendering, so its bar grows between
 * events. Ticks only while something renders in a running job.
 */
function useJobClock(all: Slot[], live: boolean): number {
  const t = lastTs(all);
  const rendering = live && all.some((s) => s.state === 'assigned');
  const [clock, setClock] = useState({ t, at: 0, now: t });
  if (clock.t !== t) setClock({ t, at: performance.now(), now: t });
  useEffect(() => {
    if (!rendering) return;
    const id = setInterval(() => setClock((c) => ({ ...c, now: c.t + (performance.now() - c.at) })), 250);
    return () => clearInterval(id);
  }, [rendering]);
  return rendering ? Math.max(t, clock.now) : t;
}

/**
 * Bar for frame k of n: a narrow vertical strip of the frame itself, taken at k/n of its width (together the bars
 * form a "time slice"). Drawn once the frame is verified and decrypted; until then, a gray bar.
 */
function Slice({ slot, n, on, h }: { slot: Slot; n: number; on: boolean; h: number }) {
  const { attempt } = slot;
  const hash = attempt?.payment_hash;
  const check = useFrameCheck(hash);
  const png = slot.state === 'verified' && attempt?.preimage ? check?.result?.png : undefined;
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !png || !hash) return;
    let live = true;
    frameBitmap(hash, png).then((bmp) => {
      const ctx = c.getContext('2d');
      if (!live || !ctx) return;
      const sw = Math.max(1, Math.round(bmp.width / n));
      const sx = Math.min(bmp.width - sw, Math.round((slot.k / n) * bmp.width));
      c.width = sw;
      c.height = bmp.height;
      ctx.drawImage(bmp, sx, 0, sw, bmp.height, 0, 0, sw, bmp.height);
      c.dataset.drawn = 'true';
    }, () => {});
    return () => {
      live = false;
    };
  }, [png, hash, n, slot.k]);
  const state = png ? 'verified' : slot.state === 'failed' ? 'failed' : slot.state === 'queued' ? 'queued' : 'empty';
  return (
    <i data-k={slot.k} data-state={state} data-on={on ? 'true' : undefined} style={{ height: `${(h * 100).toFixed(1)}%` }}>
      {png && <canvas ref={canvas} aria-hidden="true" />}
    </i>
  );
}

/**
 * Render barcode instead of a progress bar: one bar per frame (a strip of the frame itself), hatching if rejected,
 * gray until verified, a low placeholder while queued. Bar height is the frame's render time (`barHeights`): slow
 * frames, a slow worker and recomputed frames stand out, and the frame rendering now grows in real time.
 * The pointer drives the playhead, a click selects the frame; keyboard selection happens in the grid.
 */
export function Barcode({ all, shownK, label, live, onPick }: { all: Slot[]; shownK: number | null; label: string; live: boolean; onPick: (k: number) => void }) {
  const heights = barHeights(all, useJobClock(all, live));
  return (
    <div
      className="barcode"
      data-testid="barcode"
      role="img"
      aria-label={label}
      data-dense={all.length > 120 ? 'true' : undefined}
      onPointerMove={(e) => {
        const k = frameAt(e);
        if (k !== null) light.scrub(k);
      }}
      onPointerLeave={() => light.scrub(null)}
      onClick={(e) => {
        const k = frameAt(e);
        if (k !== null) onPick(k);
      }}
    >
      {all.map((s, i) => <Slice key={s.k} slot={s} n={all.length} on={s.k === shownK} h={heights[i]!} />)}
    </div>
  );
}

/** The shown frame's five colors as a thin line under the viewport. */
export function Palette({ frameId }: { frameId: number | null }) {
  useLightVersion();
  const fc = frameId === null ? undefined : light.get(frameId);
  return (
    <div className="palette" data-testid="palette" data-empty={fc ? undefined : 'true'} aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} style={fc?.palette[i] ? { backgroundColor: css(fc.palette[i]) } : undefined} />
      ))}
    </div>
  );
}
