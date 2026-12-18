import { postJson } from '../api.ts';
import type { CbReason, CircuitBreakerEvent, RogueMode, RogueRequest, Shannons } from '@framemesh/protocol';

export const ROGUE_UNAVAILABLE = 'Rogue injection is not available on this stand';
export const ROGUE_WORKER = 'w2' as const;

/** Режимы Chaos test в порядке показа (порядок не совпадает с ROGUE_MODES protocol); hint — что проверка скажет. */
export const ROGUE_OPTIONS: { mode: RogueMode; label: string; hint: string }[] = [
  { mode: 'garbage', label: 'Garbage frame', hint: 'fails the whole-frame check' },
  { mode: 'upscale', label: 'Low-sample upscale', hint: 'passes the whole frame, fails the secret tile' },
  { mode: 'wrong_key', label: 'Wrong key', hint: 'fails decryption' },
];

/** Строка статуса под кнопкой Chaos test. */
export function chaosNote(active: RogueMode | null, err: string | null): string {
  if (err) return err;
  const o = ROGUE_OPTIONS.find((x) => x.mode === active);
  return o ? `Armed: W2 sends a ${o.label.toLowerCase()} on its next frame.` : 'Nothing armed. W2 renders honestly.';
}

/** Отказ словами, без терминов протокола (SPEC-дизайн §12): итог Checks, строка Log, «cut off: …» в Workers. */
export const FAIL_TEXT: Record<CbReason | 'HASH_MISMATCH', string> = {
  HASH_MISMATCH: 'key does not match the payment',
  GCM_AUTH_FAIL: 'wrong key',
  SSIM_FAIL: 'garbage frame',
  TILE_FAIL: 'low-sample upscale',
  INVOICE_FAIL: 'invalid invoice',
};
export const CB_REASON_TEXT: Record<CbReason, string> = FAIL_TEXT;

/**
 * Из чего сложилась потеря при CB (SPEC §5.3: цена кадра плюс комиссия Hub). null — делить нечего:
 * потери нет (INVOICE_FAIL), цена джоба ещё не известна или потеря меньше цены.
 */
export function lossParts(loss: Shannons, price: Shannons | null): { worker: Shannons; fee: Shannons } | null {
  if (price === null || loss <= 0 || loss < price) return null;
  return { worker: price, fee: loss - price };
}

/** POST /api/demo/rogue. 404 (HttpError) — coordinator выключил маршрут (ROGUE_ROUTE=0): см. isNotFound. */
export const postRogue = (mode: RogueMode) => postJson('/api/demo/rogue', { worker: ROGUE_WORKER, mode } satisfies RogueRequest);

export interface Armed {
  mode: RogueMode;
  /** ts последнего CB на W2 в момент включения; null — CB ещё не было */
  lastCbTs: number | null;
}

const lastRogueCb = (breakers: CircuitBreakerEvent[]) => breakers.findLast((b) => b.worker === ROGUE_WORKER)?.ts ?? null;

/**
 * Режим действует до первого CB на W2 после включения (SPEC §5.4). Сравниваем последний CB, а не их число:
 * новый джоб начинает историю заново (пустой список режим не сбрасывает — сервер его ещё держит).
 */
export function activeMode(armed: Armed | null, breakers: CircuitBreakerEvent[]): RogueMode | null {
  if (!armed) return null;
  const last = lastRogueCb(breakers);
  return last === null || last === armed.lastCbTs ? armed.mode : null;
}

export function arm(mode: RogueMode, breakers: CircuitBreakerEvent[]): Armed {
  return { mode, lastCbTs: lastRogueCb(breakers) };
}
