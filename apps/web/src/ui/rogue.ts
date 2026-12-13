import type { CbReason, RogueMode, RogueRequest } from '@framemesh/protocol';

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
