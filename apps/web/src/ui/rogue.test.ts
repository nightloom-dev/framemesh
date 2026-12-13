import { describe, expect, it } from 'vitest';
import type { CircuitBreakerEvent } from '@framemesh/protocol';
import { activeMode, arm, CB_REASON_TEXT, nextMode, ROGUE_MODES, rogueRequest } from './rogue.ts';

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
  it('режим сбрасывается после CB на W2 и включается снова', () => {
    const cb = { type: 'circuit_breaker', worker: 'w2' } as CircuitBreakerEvent;
    const other = { type: 'circuit_breaker', worker: 'w1' } as CircuitBreakerEvent;
    const armed = arm('garbage', []);
    expect(activeMode(armed, [])).toBe('garbage');
    expect(activeMode(armed, [other])).toBe('garbage');
    expect(activeMode(armed, [cb])).toBeNull();
    expect(nextMode('garbage', 'garbage')).toBeNull();
    expect(nextMode(activeMode(armed, [cb]), 'garbage')).toBe('garbage');
    expect(activeMode(arm('garbage', [cb]), [cb])).toBe('garbage');
    expect(arm(null, [])).toBeNull();
  });
});
