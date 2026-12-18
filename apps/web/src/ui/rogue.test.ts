import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROGUE_MODES, type CircuitBreakerEvent } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { activeMode, arm, CB_REASON_TEXT, chaosNote, lossParts, postRogue, ROGUE_OPTIONS } from './rogue.ts';

describe('rogue', () => {
  it('buttons cover all protocol ROGUE_MODES without repeats', () => {
    expect(ROGUE_OPTIONS.map((o) => o.mode).sort()).toEqual([...ROGUE_MODES].sort());
  });
  afterEach(() => vi.unstubAllGlobals());
  it('request body for each mode', async () => {
    for (const { mode } of ROGUE_OPTIONS) {
      const f = vi.fn().mockResolvedValue(new Response('{}'));
      vi.stubGlobal('fetch', f);
      await postRogue(mode);
      const [url, init] = f.mock.calls[0]!;
      expect(url).toBe('/api/demo/rogue');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({ worker: 'w2', mode });
    }
  });
  it('404 (ROGUE_ROUTE=0) -> "not available", other errors give the API text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 404 })));
    const e404 = await postRogue('garbage').catch((e: unknown) => e);
    expect(isNotFound(e404)).toBe(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"no worker"}', { status: 409 })));
    const e409 = await postRogue('garbage').catch((e: unknown) => e);
    expect(isNotFound(e409)).toBe(false);
    expect((e409 as Error).message).toBe('no worker');
  });
  it('labels', () => {
    expect(ROGUE_OPTIONS.map((m) => m.label)).toEqual(['Garbage frame', 'Low-sample upscale', 'Wrong key']);
    expect(CB_REASON_TEXT.INVOICE_FAIL).toBe('invalid invoice');
  });
  it('a mode lasts until the first CB on W2 after arming, including across a job change', () => {
    const cb = (worker: 'w1' | 'w2', ts: number) => ({ type: 'circuit_breaker', worker, ts }) as CircuitBreakerEvent;
    const armed = arm('garbage', []);
    expect(activeMode(armed, [])).toBe('garbage');
    expect(activeMode(armed, [cb('w1', 5)])).toBe('garbage');
    expect(activeMode(armed, [cb('w2', 7)])).toBeNull();
    expect(activeMode(null, [])).toBeNull();
    // armed on job A's screen, where W2 already had a CB; then new job B (empty history), then a CB in it
    const cbA = cb('w2', 100);
    const again = arm('upscale', [cbA]);
    expect(activeMode(again, [cbA])).toBe('upscale');
    expect(activeMode(again, [])).toBe('upscale');
    expect(activeMode(again, [cb('w2', 200)])).toBeNull();
  });
});

describe('lossParts', () => {
  it('loss = frame price to the worker + Hub fee (SPEC §5.3)', () => {
    expect(lossParts(15_750_000, 15_000_000)).toEqual({ worker: 15_000_000, fee: 750_000 });
    expect(lossParts(15_000_000, 15_000_000)).toEqual({ worker: 15_000_000, fee: 0 });
  });

  it('nothing to split: no loss (INVOICE_FAIL), unknown price, loss below price', () => {
    expect(lossParts(0, 15_000_000)).toBeNull();
    expect(lossParts(15_750_000, null)).toBeNull();
    expect(lossParts(1_000_000, 15_000_000)).toBeNull();
  });
});

describe('chaosNote', () => {
  it('error wins; an armed mode is named in words; otherwise "Nothing armed"', () => {
    expect(chaosNote('garbage', 'boom')).toBe('boom');
    expect(chaosNote('upscale', null)).toContain('low-sample upscale');
    expect(chaosNote(null, null)).toMatch(/^Nothing armed/);
  });
  it('every mode has a hint of what the check will report', () => {
    for (const o of ROGUE_OPTIONS) expect(o.hint).not.toBe('');
  });
});
