import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { css } from '../light/color.ts';
import { light, useLightVersion } from '../light/index.ts';
import { useFrameCheck } from '../verify/index.ts';
import { frameBitmap } from './bitmaps.ts';
import type { Slot } from './frames.ts';

const frameAt = (e: PointerEvent | MouseEvent): number | null => {
  const k = e.target instanceof HTMLElement ? e.target.dataset.k : undefined;
  return k === undefined ? null : Number(k);
};

/**
 * Столбик кадра k из n: узкая вертикальная полоска самого кадра на месте k/n его ширины (вместе столбики
 * складываются в «срез времени»). Рисуется, когда кадр проверен и расшифрован; до того — пустая ниша.
 */
function Slice({ slot, n, on }: { slot: Slot; n: number; on: boolean }) {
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
  const state = png ? 'verified' : slot.state === 'failed' ? 'failed' : 'empty';
  return (
    <i data-k={slot.k} data-state={state} data-on={on ? 'true' : undefined}>
      {png && <canvas ref={canvas} aria-hidden="true" />}
    </i>
  );
}

/**
 * Штрихкод рендера вместо полосы прогресса: столбик на кадр — полоска самого кадра, отклонённый — штриховка,
 * остальные пусты. Курсор ведёт плейхед, клик выбирает кадр; с клавиатуры кадры выбираются в сетке.
 */
export function Barcode({ all, shownK, label, onPick }: { all: Slot[]; shownK: number | null; label: string; onPick: (k: number) => void }) {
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
      {all.map((s) => <Slice key={s.k} slot={s} n={all.length} on={s.k === shownK} />)}
    </div>
  );
}

/** Пять цветов показанного кадра тонкой линией под вьюпортом. */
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
