import { fromBase64, verifyFrame, type FrameRefs, type Hex, type VerifyResult } from '@framemesh/protocol';
import { AbortedError, type JobSource } from '../source/types.ts';
import type { Attempt } from '../state/job.ts';

export interface FrameCheck {
  /** ct‖tag; the ciphertext may be fetched before payment */
  blob?: Uint8Array;
  /** reference render and tile of the attempt; present once the check has fetched them (after payment) */
  refs?: FrameRefs;
  result?: VerifyResult;
  error?: string;
}

const REFS_RETRIES = 5;
const REFS_DELAY_MS = 500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Frame check cache by payment_hash: loading and verifyFrame run once per attempt; any source reuses a finished check, while an unfinished, cancelled or failed one is restarted by a new source; UI areas read the result. */
export function createCheckStore() {
  const cache = new Map<Hex, FrameCheck>();
  // check run -> the source that started it; `done` means finished with a result (valid for any source).
  // A new source restarts an unfinished run; cancelling the old source does not erase another source's entry
  const started = new Map<string, { source: JobSource; done: boolean }>();
  // blob: the source's promise; `done` means loaded (valid for any source), otherwise only for its own source: another's may be cancelled
  const blobs = new Map<Hex, { source: JobSource; p: Promise<Uint8Array>; done: boolean }>();
  const getBlob = (source: JobSource, k: number, h: Hex) => {
    const cur = blobs.get(h);
    if (cur && (cur.done || cur.source === source)) return cur.p;
    const mine = { source, p: source.blob(k, h), done: false };
    blobs.set(h, mine);
    mine.p.then(
      () => (mine.done = true),
      // drop a cancelled blob (source unsubscribed): memory cleanup only; leave the new source's entry alone
      (e: unknown) => e instanceof AbortedError && blobs.get(h) === mine && blobs.delete(h),
    );
    return mine.p;
  };
  const listeners = new Set<() => void>();
  let version = 0;
  const patch = (h: Hex, p: FrameCheck) => {
    // a new successful step clears the previous frame error (an old source may have left it); a fresh error arrives in `p`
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
        // source unsubscribed (job/recording change): not a frame error; the same hash is checked again with a new source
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
    /** Mosaic: blob only, refs untouched. */
    loadBlob(source: JobSource, k: number, a: Attempt) {
      const h = a.payment_hash;
      if (h) once('blob', h, source, async () => patch(h, { blob: await getBlob(source, k, h) }));
    },
    /** Paid attempt only (preimage present): refs are not requested before frame_paid (SPEC §4.6, AC-22). */
    verify(source: JobSource, k: number, a: Attempt) {
      const h = a.payment_hash;
      if (!h || !a.preimage || !a.nonce || !a.aad) return;
      const { preimage, nonce, aad } = a;
      once('verify', h, source, async () => {
        const blob = await getBlob(source, k, h);
        patch(h, { blob });
        let refs = await source.refs(k, h);
        // the reference render may appear slightly after frame_paid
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
