import type { CbReason, CircuitBreakerEvent, RogueMode, RogueRequest } from '@framemesh/protocol';

export const ROGUE_WORKER = 'w2' as const;

export const ROGUE_MODES: { mode: RogueMode; label: string }[] = [
  { mode: 'garbage', label: 'Corrupted / Garbage Frame' },
  { mode: 'upscale', label: 'Low-Sample / Upscale Cheat' },
  { mode: 'wrong_key', label: 'Wrong AES Key' },
];

export const CB_REASON_TEXT: Record<CbReason, string> = {
  GCM_AUTH_FAIL: 'Wrong AES Key',
  SSIM_FAIL: 'Corrupted / Garbage Frame',
  TILE_FAIL: 'Low-Sample / Upscale Cheat',
  INVOICE_FAIL: 'Invalid Invoice',
};

/** Запрос POST /api/demo/rogue; mode=null выключает рогу. */
export function rogueRequest(mode: RogueMode | null): { url: string; init: RequestInit } {
  const body: RogueRequest = { worker: ROGUE_WORKER, mode };
  return {
    url: '/api/demo/rogue',
    init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  };
}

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
