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

/** Кэш проверок кадров по payment_hash: загрузка и verifyFrame один раз на попытку, результат читают UI-области. */
export function createCheckStore() {
  const cache = new Map<Hex, FrameCheck>();
  const started = new Set<string>();
  const blobs = new Map<Hex, Promise<Uint8Array>>();
  const getBlob = (source: JobSource, k: number, h: Hex) => {
    let p = blobs.get(h);
    if (!p) blobs.set(h, (p = source.blob(k, h)));
    return p;
  };
  const listeners = new Set<() => void>();
  let version = 0;
  const patch = (h: Hex, p: FrameCheck) => {
    cache.set(h, { ...cache.get(h), ...p });
    version++;
    listeners.forEach((l) => l());
  };
  const once = (kind: string, h: Hex, run: () => Promise<void>) => {
    if (started.has(kind + h)) return;
    started.add(kind + h);
    run().catch((e: unknown) => {
      if (e instanceof AbortedError) {
        // источник отписан (смена джоба/записи): не ошибка кадра; тот же hash при новом источнике проверится заново
        started.delete(kind + h);
        blobs.delete(h);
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
      if (h) once('blob', h, async () => patch(h, { blob: await getBlob(source, k, h) }));
    },
    /** Только оплаченная попытка (preimage есть): refs до frame_paid не запрашиваются (SPEC §4.6, AC-22). */
    verify(source: JobSource, k: number, a: Attempt) {
      const h = a.payment_hash;
      if (!h || !a.preimage || !a.nonce || !a.aad) return;
      const { preimage, nonce, aad } = a;
      once('verify', h, async () => {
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
