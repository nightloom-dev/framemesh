import { useEffect, useSyncExternalStore } from 'react';
import type { Hex } from '@framemesh/protocol';
import { useJobSession } from '../session.tsx';
import { checkStore, type FrameCheck } from './store.ts';

/** Результат проверки попытки (blob, расшифрованный PNG, вердикт); Inspector берёт готовое, не пересчитывая. */
export function useFrameCheck(payment_hash: Hex | undefined): FrameCheck | undefined {
  return useSyncExternalStore(checkStore.subscribe, () => (payment_hash ? checkStore.get(payment_hash) : undefined));
}

/** Запускает загрузку и проверку всех попыток джоба; вызывается один раз (Timeline). */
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

/** Перерисовка на любое изменение кэша (прогресс, платёжный лог). */
export function useCheckVersion(): number {
  return useSyncExternalStore(checkStore.subscribe, checkStore.version);
}
