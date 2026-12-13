import { describe, expect, it } from 'vitest';
import { CB_REASON_TEXT, ROGUE_MODES, rogueRequest } from './rogue.ts';

describe('rogue', () => {
  it('тело запроса для каждого режима', () => {
    for (const { mode } of ROGUE_MODES) {
      const { url, init } = rogueRequest(mode);
      expect(url).toBe('/api/demo/rogue');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({ worker: 'w2', mode });
    }
    expect(JSON.parse(rogueRequest(null).init.body as string)).toEqual({ worker: 'w2', mode: null });
  });
  it('подписи', () => {
    expect(ROGUE_MODES.map((m) => m.label)).toEqual(['Corrupted / Garbage Frame', 'Low-Sample / Upscale Cheat', 'Wrong AES Key']);
    expect(CB_REASON_TEXT.INVOICE_FAIL).toBe('Invalid Invoice');
  });
});
