// LightStore: FrameColor cache per frame, selected frame, playhead and finale. No DOM.
import type { FrameColor } from './analyze.ts';

/** Render finale: none means not announced, done means the render finished (the download button is primary). `running` stays in the type for compatibility. */
export type Finale = 'none' | 'running' | 'done';

export function createStore() {
  const frames = new Map<number, FrameColor>();
  /** verified frames in verification order */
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
    /** Frame verified: from now on it can provide the accent. Without analysis it cannot. */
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
    /** Accent frame: under the playhead, else selected, else last verified; null means a white accent. */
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
