// Подача кадров рендера в анализ цвета: проверенный кадр → ingest и `verified`, конец рендера → `complete`.
// Анализ об интерфейсе ничего не знает; интерфейс от анализа не зависит — эта связка только сообщает ему о кадрах.
import { useEffect, useRef } from 'react';
import type { Hex } from '@framemesh/protocol';
import { light } from '../light/index.ts';
import { useJobSession } from '../session.tsx';
import type { JobSource } from '../source/types.ts';
import { checkStore } from '../verify/store.ts';
import { frameBitmap } from './bitmaps.ts';
import type { Slot } from './frames.ts';

interface Feed {
  source: JobSource;
  /** кадр → попытка, отданная анализу */
  verified: Map<number, Hex>;
  completed: boolean;
}

/** Вызывается один раз (Timeline). */
export function useLightFeed(all: Slot[]): void {
  const { view, source, selectedK } = useJobSession();
  const feed = useRef<Feed | null>(null);

  // новая сессия (рендер, запись, Play again) — цвет с нуля; уход со страницы — тоже
  useEffect(() => {
    if (!source) return;
    light.reset();
    feed.current = { source, verified: new Map(), completed: false };
    return () => {
      feed.current = null;
      light.reset();
    };
  }, [source]);

  useEffect(() => light.setSource(selectedK), [selectedK, source]);

  useEffect(() => {
    const f = feed.current;
    if (!f || f.source !== source) return;
    let lastK = 0;
    for (const s of all) {
      const h = s.attempt?.payment_hash;
      if (s.state !== 'verified' || !h) continue;
      lastK = Math.max(lastK, s.k);
      const png = checkStore.get(h)?.result?.png;
      if (!png || f.verified.get(s.k) === h) continue;
      f.verified.set(s.k, h);
      frameBitmap(h, png)
        .then((bmp) => light.ingest(s.k, bmp))
        .then(() => {
          if (feed.current === f) light.event('verified', s.k);
        })
        .catch(() => {}); // кадр не декодировался: цвета от него нет, интерфейс работает
    }
    if (view.done && !f.completed) {
      f.completed = true;
      light.event('complete', lastK);
    }
  });
}
