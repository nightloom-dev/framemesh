import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useFrameCheck } from '../verify/index.ts';
import { pngSize } from '../verify/logic.ts';
import { frameBitmap } from './bitmaps.ts';
import { Palette } from './Barcode.tsx';
import type { Slot } from './frames.ts';
import { CloseIcon } from './icons.tsx';

const CORNERS = ['tl', 'tr', 'bl', 'br'] as const;
const FADE_MS = 150;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Крупный кадр: ниша, кадр во всю её ширину, приводные метки по углам. Вьюпорт держит последний готовый кадр,
 * пока запрошенный не расшифрован; новый проявляется поверх старого за 150 мс. Зерно — только пока готового кадра
 * не было вовсе. Под нишей — палитра показанного кадра, ниже `children` (штрихкод).
 */
export function Viewport({ slot, children }: { slot: Slot | undefined; children?: ReactNode }) {
  const attempt = slot?.attempt;
  const hash = attempt?.payment_hash;
  const check = useFrameCheck(hash);
  const png = attempt?.preimage ? check?.result?.png : undefined;
  const k = slot?.k ?? -1;
  const failed = slot?.state === 'failed';
  const front = useRef<HTMLCanvasElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const aspect = useRef(16 / 9);
  // кадр, который сейчас на экране: может отличаться от запрошенного, пока тот не готов
  const [shown, setShown] = useState<{ k: number; failed: boolean } | null>(null);
  const size = png ? pngSize(png) : null;
  if (size) aspect.current = size.width / size.height;

  // новый рендер: кадров ещё нет — вьюпорт пуст
  useEffect(() => {
    if (slot) return;
    for (const c of [front.current, back.current]) {
      c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
      if (c) delete c.dataset.drawn;
    }
    setShown(null);
  }, [slot]);

  useEffect(() => {
    if (!png || !hash) return; // кадр не готов — на экране остаётся прежний
    let live = true;
    frameBitmap(hash, png).then((bmp) => {
      const f = front.current;
      const b = back.current;
      if (!live || !f || !b) return;
      const had = f.dataset.drawn === 'true';
      if (had) {
        // прежний кадр уходит вниз и держится, пока новый проявляется
        b.width = f.width;
        b.height = f.height;
        b.getContext('2d')?.drawImage(f, 0, 0);
      }
      f.width = bmp.width;
      f.height = bmp.height;
      f.getContext('2d')?.drawImage(bmp, 0, 0);
      f.dataset.drawn = 'true';
      if (had && !reducedMotion()) f.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
      setShown({ k, failed });
    }, () => {});
    return () => {
      live = false;
    };
  }, [k, hash, png, failed]);

  return (
    <div className="stage-col" style={{ '--ar': aspect.current } as CSSProperties}>
      <div className="viewport inset-over" data-testid="viewport" data-state={slot?.state ?? 'empty'} data-k={slot?.k} data-shown={shown?.k}>
        <canvas ref={back} width={64} height={36} aria-hidden="true" />
        <canvas ref={front} width={64} height={36} />
        {!shown && slot && slot.state !== 'queued' && <i className="grain-fill" aria-hidden="true" />}
        {CORNERS.map((c) => <i key={c} className="reg" data-corner={c} aria-hidden="true" />)}
        {shown ? (
          <span className="no num" data-failed={shown.failed || undefined}>F{shown.k}{shown.failed && <CloseIcon />}</span>
        ) : (
          !slot && <p className="viewport-empty">The first frame appears here once it is rendered.</p>
        )}
      </div>
      <Palette frameId={shown && !shown.failed ? shown.k : null} />
      {children}
    </div>
  );
}
