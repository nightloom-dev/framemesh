// Рендеры этого браузера (localStorage): списка джобов на сервере нет (ADR-0021).
import type { DemoSceneId } from '@framemesh/protocol';

export const RENDERS_KEY = 'framemesh.renders';
export const MAX_RENDERS = 50;

export interface RenderEntry {
  job_id: string;
  /** id демо-сцены или `upload` */
  scene: DemoSceneId | 'upload';
  /** ISO 8601, UTC */
  created_at: string;
}

/** Битый JSON и записи не той формы — пустой список / пропуск записи. */
export function loadRenders(storage: Pick<Storage, 'getItem'>): RenderEntry[] {
  try {
    const raw: unknown = JSON.parse(storage.getItem(RENDERS_KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw.filter((e): e is RenderEntry => typeof e?.job_id === 'string' && typeof e.scene === 'string' && typeof e.created_at === 'string')
      : [];
  } catch {
    return [];
  }
}

/** Новые первыми, без повторов id, не больше MAX_RENDERS. Хранилище недоступно — запись молча пропускается: история не важнее джоба. */
export function addRender(storage: Pick<Storage, 'getItem' | 'setItem'>, entry: RenderEntry): void {
  const list = [entry, ...loadRenders(storage).filter((e) => e.job_id !== entry.job_id)].slice(0, MAX_RENDERS);
  try {
    storage.setItem(RENDERS_KEY, JSON.stringify(list));
  } catch {
    /* квота или приватный режим */
  }
}

/** Убирает запись из истории (джоб забыт стендом). Хранилище недоступно — молча: как addRender. */
export function removeRender(storage: Pick<Storage, 'getItem' | 'setItem'>, jobId: string): void {
  try {
    storage.setItem(RENDERS_KEY, JSON.stringify(loadRenders(storage).filter((e) => e.job_id !== jobId)));
  } catch {
    /* квота или приватный режим */
  }
}
