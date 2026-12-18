import { useEffect, useSyncExternalStore } from 'react';
import type { Hex } from '@framemesh/protocol';
import { useJobSession } from '../session.tsx';
import { checkStore, type FrameCheck } from './store.ts';

/** Attempt check result (blob, decrypted PNG, verdict); Inspector reads it as is, without recomputing. */
export function useFrameCheck(payment_hash: Hex | undefined): FrameCheck | undefined {
  return useSyncExternalStore(checkStore.subscribe, () => (payment_hash ? checkStore.get(payment_hash) : undefined));
}

/** Starts loading and checking all attempts of the job; called once (Timeline). */
export function useFrameVerification(): void {
  const { view, source } = useJobSession();
  useEffect(() => {
    if (!source) return;
    for (const [k, list] of Object.entries(view.frames)) {
      for (const a of list) {
        checkStore.loadBlob(source, Number(k), a);
        checkStore.verify(source, Number(k), a);
      }
    }
  }, [view.frames, source]);
}

/** Redraw on any cache change (progress, payment log). */
export function useCheckVersion(): number {
  return useSyncExternalStore(checkStore.subscribe, checkStore.version);
}
