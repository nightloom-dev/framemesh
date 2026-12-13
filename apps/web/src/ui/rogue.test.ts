import { describe, expect, it } from 'vitest';
import type { CircuitBreakerEvent } from '@framemesh/protocol';
import { activeMode, arm, CB_REASON_TEXT, ROGUE_MODES, rogueRequest } from './rogue.ts';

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
  it('режим действует до первого CB на W2 после включения, в том числе через смену джоба', () => {
    const cb = (worker: 'w1' | 'w2', ts: number) => ({ type: 'circuit_breaker', worker, ts }) as CircuitBreakerEvent;
    const armed = arm('garbage', []);
    expect(activeMode(armed, [])).toBe('garbage');
    expect(activeMode(armed, [cb('w1', 5)])).toBe('garbage');
    expect(activeMode(armed, [cb('w2', 7)])).toBeNull();
    expect(activeMode(null, [])).toBeNull();
    // включили на экране джоба A, где CB на W2 уже был; затем новый джоб B (история пуста), затем CB в нём
    const cbA = cb('w2', 100);
    const again = arm('upscale', [cbA]);
    expect(activeMode(again, [cbA])).toBe('upscale');
    expect(activeMode(again, [])).toBe('upscale');
    expect(activeMode(again, [cb('w2', 200)])).toBeNull();
  });
});
