// Цвет из кадров рендера: анализ подтверждённых кадров (палитра, доминирующий, акцент, гистограмма) и акцент интерфейса.
// Единственный экземпляр и его API; интерфейс работает и без анализа: ни функция, ни статус от него не зависят.
import { useSyncExternalStore } from 'react';
import { analyze, type FrameColor } from './analyze.ts';
import type { AnalyzeRequest, AnalyzeResponse } from './analyze.worker.ts';
import { accentColor } from './color.ts';
import { CFG } from './config.ts';
import { createStore, type Finale } from './store.ts';

export type { FrameColor } from './analyze.ts';
export type { Finale } from './store.ts';

/** Плитка шума для зерна: создаётся один раз. */
function noiseTile(size: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return 'none';
  const img = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = Math.floor(Math.random() * 256);
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return `url(${canvas.toDataURL('image/png')})`;
}

type Job = { frameId: number; rgba: Uint8ClampedArray; resolve: (fc: FrameColor) => void };

/** Анализ в воркере; воркера нет или он упал — тот же расчёт в главном потоке. */
function createAnalyzer() {
  const { w, h } = CFG.analysis;
  const pending = new Map<number, Job>();
  let worker: Worker | null = null;
  let broken = false;
  let seq = 0;
  let ctx: CanvasRenderingContext2D | null = null;

  const local = (job: Job) => job.resolve(analyze(job.frameId, job.rgba, w, h));
  const fallback = () => {
    broken = true;
    worker?.terminate();
    worker = null;
    pending.forEach(local);
    pending.clear();
  };
  const start = () => {
    if (worker || broken) return worker;
    try {
      worker = new Worker(new URL('./analyze.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<AnalyzeResponse>) => {
        const job = pending.get(e.data.id);
        pending.delete(e.data.id);
        job?.resolve(e.data.color);
      };
      worker.onerror = fallback;
    } catch {
      broken = true;
    }
    return worker;
  };

  /** Уменьшение до 64×36 — здесь, расчёт — в воркере. */
  return (frameId: number, bitmap: ImageBitmap): Promise<FrameColor> => {
    if (!ctx) {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) ctx.imageSmoothingQuality = 'high';
    }
    if (!ctx) return Promise.reject(new Error('canvas 2d is not available'));
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    return new Promise((resolve) => {
      const job = { frameId, rgba, resolve };
      const target = start();
      if (!target) return local(job);
      const id = ++seq;
      pending.set(id, job);
      target.postMessage({ id, frameId, rgba, w, h } satisfies AnalyzeRequest);
    });
  };
}

function createLight() {
  const store = createStore();
  let run: ReturnType<typeof createAnalyzer> | null = null;
  /** растёт на reset(): анализ, начатый до него, в кэш не попадает */
  let epoch = 0;
  let accent: string | null = null;

  if (typeof document !== 'undefined') {
    document.documentElement.style.setProperty('--grain', noiseTile(CFG.grain.size));
    // акцент — из кадра-источника; без цвета свойство снимается, и действует белый токен (переход 300 мс — в css)
    store.subscribe(() => {
      const k = store.source();
      const fc = k === null ? undefined : store.get(k);
      const next = fc && fc.accentHue !== null ? accentColor(fc) : null;
      if (next === accent) return;
      accent = next;
      const root = document.documentElement.style;
      if (next) root.setProperty('--accent', next);
      else root.removeProperty('--accent');
    });
  }

  return {
    /** Анализ кадра в воркере; результат кэшируется по frameId до reset(). */
    async ingest(frameId: number, bitmap: ImageBitmap): Promise<FrameColor> {
      const cached = store.get(frameId);
      if (cached) return cached;
      const at = epoch;
      const fc = await (run ??= createAnalyzer())(frameId, bitmap);
      if (at === epoch) store.put(fc);
      return fc;
    },
    /** Выбранный кадр: акцент берётся из него, иначе из последнего подтверждённого. */
    setSource: (frameId: number | null): void => store.select(frameId),
    /** `quiet` — событие из истории рендера; на цвет не влияет, оставлен для совместимости вызовов. */
    event(kind: 'verified' | 'rejected' | 'complete', frameId: number): void {
      if (kind === 'verified') store.verify(frameId);
      else if (kind === 'complete') store.setFinale('done');
    },
    /** Наведение на штрихкод двигает плейхед (и акцент); null — отпустить. */
    scrub: (frameId: number | null): void => store.setPlayhead(frameId),
    /** Смена рендера: кэш забыт, акцент снова белый. */
    reset(): void {
      epoch++;
      store.reset();
    },
    get: store.get,
    subscribe: store.subscribe,
    version: store.version,
    playhead: store.playhead,
    finale: store.finale,
  };
}

export const light = createLight();

/** Кадр под курсором на штрихкоде; null — плейхед свободен. */
export const usePlayhead = (): number | null => useSyncExternalStore(light.subscribe, light.playhead);
/** Перерисовка на любое изменение: новый FrameColor, выбор, плейхед. */
export const useLightVersion = (): number => useSyncExternalStore(light.subscribe, light.version);
export const useFinale = (): Finale => useSyncExternalStore(light.subscribe, light.finale);
