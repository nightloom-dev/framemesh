import { fixtures } from '@framemesh/protocol/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANCHOR_TIMEOUT_MS } from '../api.ts';
import { mp4Plan, mp4Source, pollAnchor, postAnchor } from './anchor.ts';

const json = (body: unknown) => new Response(JSON.stringify(body));
const job = (status: 'pending' | 'committed') => ({ anchor: { tx_hash: fixtures.anchorResponse.tx_hash, status } });

describe('anchor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('postAnchor: a hung POST fails exactly after ANCHOR_TIMEOUT_MS', async () => {
    vi.stubGlobal('fetch', () => new Promise<never>(() => {}));
    let err: Error | undefined;
    postAnchor('j 1').catch((e: Error) => (err = e));
    await vi.advanceTimersByTimeAsync(ANCHOR_TIMEOUT_MS - 1);
    expect(err).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(err?.message).toMatch(/No answer from the coordinator/);
  });

  it('mp4Plan', () => {
    expect(mp4Plan(false, false)).toBe('none');
    expect(mp4Plan(false, true)).toBe('none');
    expect(mp4Plan(true, false)).toBe('player');
    expect(mp4Plan(true, true)).toBe('unavailable');
  });

  it('mp4Source: Replay looks at outputs, Live at PASS frames', () => {
    expect(mp4Source(true, ['mp4', 'zip'], 0)).toBe(true);
    expect(mp4Source(true, ['zip'], 5)).toBe(false);
    expect(mp4Source(false, [], 1)).toBe(true);
    expect(mp4Source(false, ['mp4'], 0)).toBe(false);
  });

  it('pending -> committed via polling, then polling stops', async () => {
    const answers = [job('pending'), job('committed')];
    const f = vi.fn(async () => json(answers.shift() ?? job('committed')));
    vi.stubGlobal('fetch', f);
    const seen: string[] = [];
    pollAnchor('j1', (a) => seen.push(a.status), () => {}, { intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).toEqual(['pending', 'committed']);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('stop halts polling', async () => {
    const f = vi.fn(async () => json(job('pending')));
    vi.stubGlobal('fetch', f);
    const stop = pollAnchor('j1', () => {}, () => {}, { intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a polling error goes to onError, polling continues', async () => {
    const f = vi.fn(async () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', f);
    const errs: Error[] = [];
    const stop = pollAnchor('j1', () => {}, (e) => errs.push(e), { intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    expect(errs).toHaveLength(2);
  });

  it('hung request: 8 s deadline, no new requests until it ends; then polling continues', async () => {
    const f = vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_, rej) => init!.signal!.addEventListener('abort', () => rej(new Error('aborted')))));
    vi.stubGlobal('fetch', f);
    const errs: Error[] = [];
    const stop = pollAnchor('j1', () => {}, (e) => errs.push(e), { intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(8999); // first poll at 1000, deadline at 9000
    expect(f).toHaveBeenCalledTimes(1);
    expect(errs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(errs.map((e) => e.message)).toEqual(['request timed out']);
    await vi.advanceTimersByTimeAsync(1000); // next tick at 10000
    expect(f).toHaveBeenCalledTimes(2);
    stop();
  });
});
