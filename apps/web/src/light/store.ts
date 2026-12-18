// LightStore: кэш FrameColor по кадру, выбранный кадр, плейхед и финал. Без DOM.
import type { FrameColor } from './analyze.ts';

/** Финал рендера: none — не объявлен, done — рендер завершён (кнопка скачивания главная). `running` — в типе для совместимости. */
export type Finale = 'none' | 'running' | 'done';

export function createStore() {
  const frames = new Map<number, FrameColor>();
  /** подтверждённые кадры в порядке подтверждения */
  let order: number[] = [];
  let selected: number | null = null;
  let playhead: number | null = null;
  let finale: Finale = 'none';
  let version = 0;
  const listeners = new Set<() => void>();
  const touch = () => {
    version++;
    listeners.forEach((l) => l());
  };

  return {
    put(fc: FrameColor) {
      frames.set(fc.frameId, fc);
      touch();
    },
    get: (frameId: number): FrameColor | undefined => frames.get(frameId),
    /** Кадр подтверждён: с этого момента он может дать акцент. Без анализа — не может. */
    verify(frameId: number) {
      if (!frames.has(frameId) || order.includes(frameId)) return;
      order.push(frameId);
      touch();
    },
    selected: (): number | null => selected,
    select(frameId: number | null) {
      if (selected === frameId) return;
      selected = frameId;
      touch();
    },
    setPlayhead(frameId: number | null) {
      if (playhead === frameId) return;
      playhead = frameId;
      touch();
    },
    playhead: (): number | null => playhead,
    /** Кадр акцента: под плейхедом, иначе выбранный, иначе последний подтверждённый; null — акцент белый. */
    source(): number | null {
      for (const k of [playhead, selected]) if (k !== null && order.includes(k)) return k;
      return order.at(-1) ?? null;
    },
    finale: (): Finale => finale,
    setFinale(next: Finale) {
      if (finale === next) return;
      finale = next;
      touch();
    },
    reset() {
      frames.clear();
      order = [];
      selected = null;
      playhead = null;
      finale = 'none';
      touch();
    },
    version: (): number => version,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}
