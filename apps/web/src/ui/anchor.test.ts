import { fixtures } from '@framemesh/protocol/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mp4Plan, pollAnchor, replayOutputs } from './anchor.ts';

const json = (body: unknown) => new Response(JSON.stringify(body));
const job = (status: 'pending' | 'committed') => ({ anchor: { tx_hash: fixtures.anchorResponse.tx_hash, status } });

describe('anchor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('mp4Plan', () => {
    expect(mp4Plan(0, false)).toBe('none');
    expect(mp4Plan(0, true)).toBe('none');
    expect(mp4Plan(3, false)).toBe('player');
    expect(mp4Plan(3, true)).toBe('unavailable');
  });

  it('pending -> committed по опросу, затем опрос прекращается', async () => {
    const answers = [job('pending'), job('committed')];
    const f = vi.fn(async () => json(answers.shift() ?? job('committed')));
    const seen: string[] = [];
    pollAnchor('j1', (a) => seen.push(a.status), () => {}, { fetchFn: f as never, intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen).toEqual(['pending', 'committed']);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('stop останавливает опрос', async () => {
    const f = vi.fn(async () => json(job('pending')));
    const stop = pollAnchor('j1', () => {}, () => {}, { fetchFn: f as never, intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('ошибка опроса уходит в onError, опрос живёт', async () => {
    const f = vi.fn(async () => new Response('', { status: 500 }));
    const errs: Error[] = [];
    const stop = pollAnchor('j1', () => {}, (e) => errs.push(e), { fetchFn: f as never, intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    expect(errs).toHaveLength(2);
  });

  it('replayOutputs: SPA-fallback (text/html) не считается файлом', async () => {
    const f = vi.fn(async () => new Response('', { headers: { 'content-type': 'text/html' } }));
    expect(await replayOutputs('/replay/r', f as never)).toEqual({ mp4: false, zip: false });
  });

  it('replayOutputs: HEAD по файлам', async () => {
    const f = vi.fn(async (url: string) => new Response('', { status: url.endsWith('.mp4') ? 200 : 404 }));
    expect(await replayOutputs('/replay/r', f as never)).toEqual({ mp4: true, zip: false });
  });
});
