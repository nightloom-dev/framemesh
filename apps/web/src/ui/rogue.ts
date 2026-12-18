import { postJson } from '../api.ts';
import type { CbReason, CircuitBreakerEvent, RogueMode, RogueRequest, Shannons } from '@framemesh/protocol';

export const ROGUE_UNAVAILABLE = 'Rogue injection is not available on this stand';
export const ROGUE_WORKER = 'w2' as const;

/** Chaos test modes in display order (differs from protocol ROGUE_MODES); hint is what the check will report. */
export const ROGUE_OPTIONS: { mode: RogueMode; label: string; hint: string }[] = [
  { mode: 'garbage', label: 'Garbage frame', hint: 'fails the whole-frame check' },
  { mode: 'upscale', label: 'Low-sample upscale', hint: 'passes the whole frame, fails the secret tile' },
  { mode: 'wrong_key', label: 'Wrong key', hint: 'fails decryption' },
];

/** Status line under the Chaos test button. */
export function chaosNote(active: RogueMode | null, err: string | null): string {
  if (err) return err;
  const o = ROGUE_OPTIONS.find((x) => x.mode === active);
  return o ? `Armed: W2 sends a ${o.label.toLowerCase()} on its next frame.` : 'Nothing armed. W2 renders honestly.';
}

/** Rejection in words, without protocol terms (SPEC design §12): Checks summary, Log row, "cut off: …" in Workers. */
export const FAIL_TEXT: Record<CbReason | 'HASH_MISMATCH', string> = {
  HASH_MISMATCH: 'key does not match the payment',
  GCM_AUTH_FAIL: 'wrong key',
  SSIM_FAIL: 'garbage frame',
  TILE_FAIL: 'low-sample upscale',
  INVOICE_FAIL: 'invalid invoice',
};
export const CB_REASON_TEXT: Record<CbReason, string> = FAIL_TEXT;

/**
 * Breakdown of a CB loss (SPEC §5.3: frame price plus the Hub fee). null when there is nothing to split:
 * no loss (INVOICE_FAIL), the job price is not known yet, or the loss is below the price.
 */
export function lossParts(loss: Shannons, price: Shannons | null): { worker: Shannons; fee: Shannons } | null {
  if (price === null || loss <= 0 || loss < price) return null;
  return { worker: price, fee: loss - price };
}

/** POST /api/demo/rogue. 404 (HttpError) means the coordinator disabled the route (ROGUE_ROUTE=0): see isNotFound. */
export const postRogue = (mode: RogueMode) => postJson('/api/demo/rogue', { worker: ROGUE_WORKER, mode } satisfies RogueRequest);

export interface Armed {
  mode: RogueMode;
  /** ts of the last CB on W2 when armed; null if there was no CB yet */
  lastCbTs: number | null;
}

const lastRogueCb = (breakers: CircuitBreakerEvent[]) => breakers.findLast((b) => b.worker === ROGUE_WORKER)?.ts ?? null;

/**
 * A mode lasts until the first CB on W2 after it was armed (SPEC §5.4). Compare the last CB, not the count:
 * a new job starts the history over (an empty list does not reset the mode, since the server still holds it).
 */
export function activeMode(armed: Armed | null, breakers: CircuitBreakerEvent[]): RogueMode | null {
  if (!armed) return null;
  const last = lastRogueCb(breakers);
  return last === null || last === armed.lastCbTs ? armed.mode : null;
}

export function arm(mode: RogueMode, breakers: CircuitBreakerEvent[]): Armed {
  return { mode, lastCbTs: lastRogueCb(breakers) };
}
