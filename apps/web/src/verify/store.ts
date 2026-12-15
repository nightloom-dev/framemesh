import { fromBase64, verifyFrame, type FrameRefs, type Hex, type VerifyResult } from '@framemesh/protocol';
import { AbortedError, type JobSource } from '../source/types.ts';
import type { Attempt } from '../state/job.ts';

export interface FrameCheck {
  /** ct‖tag; шифротекст можно брать до оплаты */
  blob?: Uint8Array;
  /** эталон и тайл попытки; есть, когда проверка их получила (после оплаты) */
  refs?: FrameRefs;
  result?: VerifyResult;
  error?: string;
}

const REFS_RETRIES = 5;
const REFS_DELAY_MS = 500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Кэш проверок кадров по payment_hash: загрузка и verifyFrame один раз на попытку; завершённую проверку переиспользует любой источник, незавершённую, отменённую или упавшую — новый источник запускает заново, результат читают UI-области. */
export function createCheckStore() {
  const cache = new Map<Hex, FrameCheck>();
  // запуск проверки -> источник, который её начал; `done` — завершена с результатом (годится любому источнику).
  // Незавершённую новый источник перезапускает, отмена старого чужую запись не стирает
  const started = new Map<string, { source: JobSource; done: boolean }>();
  // blob: промис источника; `done` — загружен (годится любому источнику), иначе только своему: чужой может быть отменён
  const blobs = new Map<Hex, { source: JobSource; p: Promise<Uint8Array>; done: boolean }>();
  const getBlob = (source: JobSource, k: number, h: Hex) => {
    const cur = blobs.get(h);
    if (cur && (cur.done || cur.source === source)) return cur.p;
    const mine = { source, p: source.blob(k, h), done: false };
    blobs.set(h, mine);
    mine.p.then(
      () => (mine.done = true),
      // отменённый (источник отписан) blob убираем — только очистка памяти; запись нового источника не трогаем
      (e: unknown) => e instanceof AbortedError && blobs.get(h) === mine && blobs.delete(h),
    );
    return mine.p;
  };
  const listeners = new Set<() => void>();
  let version = 0;
  const patch = (h: Hex, p: FrameCheck) => {
    // новый успешный шаг снимает прежнюю ошибку кадра (её мог оставить старый источник); свежая ошибка приходит в `p`
    cache.set(h, { ...cache.get(h), error: undefined, ...p });
    version++;
    listeners.forEach((l) => l());
  };
  const once = (kind: string, h: Hex, source: JobSource, run: () => Promise<void>) => {
    const key = kind + h;
    const cur = started.get(key);
    if (cur && (cur.done || cur.source === source)) return;
    const mine = { source, done: false };
    started.set(key, mine);
    run().then(() => (mine.done = true), (e: unknown) => {
      if (e instanceof AbortedError) {
        // источник отписан (смена джоба/записи): не ошибка кадра; тот же hash при новом источнике проверится заново
        if (started.get(key) === mine) started.delete(key);
        return;
      }
      patch(h, { error: e instanceof Error ? e.message : String(e) });
    });
  };

  return {
    get: (h: Hex) => cache.get(h),
    version: () => version,
    subscribe(l: () => void) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    /** Мозаика: только blob, refs не трогаем. */
    loadBlob(source: JobSource, k: number, a: Attempt) {
      const h = a.payment_hash;
      if (h) once('blob', h, source, async () => patch(h, { blob: await getBlob(source, k, h) }));
    },
    /** Только оплаченная попытка (preimage есть): refs до frame_paid не запрашиваются (SPEC §4.6, AC-22). */
    verify(source: JobSource, k: number, a: Attempt) {
      const h = a.payment_hash;
      if (!h || !a.preimage || !a.nonce || !a.aad) return;
      const { preimage, nonce, aad } = a;
      once('verify', h, source, async () => {
        const blob = await getBlob(source, k, h);
        patch(h, { blob });
        let refs = await source.refs(k, h);
        // эталон может появиться чуть позже frame_paid
        for (let i = 0; !refs && i < REFS_RETRIES; i++) {
          await sleep(REFS_DELAY_MS);
          refs = await source.refs(k, h);
        }
        if (!refs) throw new Error(`refs for frame ${k} are not available`);
        patch(h, { refs });
        const result = await verifyFrame({
          ct: blob, nonce, aad, payment_hash: h, preimage,
          ref_png: fromBase64(refs.ref_png), tile_png: fromBase64(refs.tile_png), x: refs.x, y: refs.y,
        });
        patch(h, { result });
      });
    },
  };
}

export const checkStore = createCheckStore();
