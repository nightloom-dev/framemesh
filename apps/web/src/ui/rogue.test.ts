import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROGUE_MODES, type CircuitBreakerEvent } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { activeMode, arm, CB_REASON_TEXT, chaosNote, lossParts, postRogue, ROGUE_OPTIONS } from './rogue.ts';

describe('rogue', () => {
  it('кнопки покрывают все ROGUE_MODES protocol без повторов', () => {
    expect(ROGUE_OPTIONS.map((o) => o.mode).sort()).toEqual([...ROGUE_MODES].sort());
  });
  afterEach(() => vi.unstubAllGlobals());
  it('тело запроса для каждого режима', async () => {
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
  it('404 (ROGUE_ROUTE=0) -> «not available», прочие ошибки — текст API', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 404 })));
    const e404 = await postRogue('garbage').catch((e: unknown) => e);
    expect(isNotFound(e404)).toBe(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"no worker"}', { status: 409 })));
    const e409 = await postRogue('garbage').catch((e: unknown) => e);
    expect(isNotFound(e409)).toBe(false);
    expect((e409 as Error).message).toBe('no worker');
  });
  it('подписи', () => {
    expect(ROGUE_OPTIONS.map((m) => m.label)).toEqual(['Garbage frame', 'Low-sample upscale', 'Wrong AES key']);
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

describe('lossParts', () => {
  it('потеря = цена кадра воркеру + комиссия Hub (SPEC §5.3)', () => {
    expect(lossParts(15_750_000, 15_000_000)).toEqual({ worker: 15_000_000, fee: 750_000 });
    expect(lossParts(15_000_000, 15_000_000)).toEqual({ worker: 15_000_000, fee: 0 });
  });

  it('делить нечего: потери нет (INVOICE_FAIL), цена не известна, потеря меньше цены', () => {
    expect(lossParts(0, 15_000_000)).toBeNull();
    expect(lossParts(15_750_000, null)).toBeNull();
    expect(lossParts(1_000_000, 15_000_000)).toBeNull();
  });
});

describe('chaosNote', () => {
  it('ошибка главнее; включённый режим называется словами; иначе «ничего не включено»', () => {
    expect(chaosNote('garbage', 'boom')).toBe('boom');
    expect(chaosNote('upscale', null)).toContain('low-sample upscale');
    expect(chaosNote(null, null)).toMatch(/^Nothing armed/);
  });
  it('у каждого режима есть подсказка, что проверка скажет', () => {
    for (const o of ROGUE_OPTIONS) expect(o.hint).not.toBe('');
  });
});
