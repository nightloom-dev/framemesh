import { fixtures } from '@framemesh/protocol/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAnchor, mp4Plan, pollAnchor, replayOutputs } from './anchor.ts';

const json = (body: unknown) => new Response(JSON.stringify(body));
const job = (status: 'pending' | 'committed') => ({ anchor: { tx_hash: fixtures.anchorResponse.tx_hash, status } });

describe('anchor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('mp4Plan', () => {
    expect(mp4Plan(0, false)).toBe('none');
    expect(mp4Plan(0, true)).toBe('none');
    expect(mp4Plan(3, false)).toBe('player');
    expect(mp4Plan(3, true)).toBe('unavailable');
  });

  it('pending -> committed по опросу, затем опрос прекращается', async () => {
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

  it('stop останавливает опрос', async () => {
    const f = vi.fn(async () => json(job('pending')));
    vi.stubGlobal('fetch', f);
    const stop = pollAnchor('j1', () => {}, () => {}, { intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('ошибка опроса уходит в onError, опрос живёт', async () => {
    const f = vi.fn(async () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', f);
    const errs: Error[] = [];
    const stop = pollAnchor('j1', () => {}, (e) => errs.push(e), { intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(2000);
    stop();
    expect(errs).toHaveLength(2);
  });

  it('replayOutputs: SPA-fallback (text/html) не считается файлом', async () => {
    const f = vi.fn(async () => new Response('', { headers: { 'content-type': 'text/html' } }));
    vi.stubGlobal('fetch', f);
    expect(await replayOutputs('/replay/r')).toEqual({ mp4: false, zip: false });
  });

  it('replayOutputs: HEAD по файлам', async () => {
    const f = vi.fn(async (url: string) => new Response('', { status: url.endsWith('.mp4') ? 200 : 404 }));
    vi.stubGlobal('fetch', f);
    expect(await replayOutputs('/replay/r')).toEqual({ mp4: true, zip: false });
  });

  it('fetchAnchor: anchor из JobInfo; нет anchor или ошибка — null', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(job('pending'))));
    expect(await fetchAnchor('j1')).toEqual(job('pending').anchor);
    vi.stubGlobal('fetch', vi.fn(async () => json({ job_id: 'j1' })));
    expect(await fetchAnchor('j1')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"job not found"}', { status: 404 })));
    expect(await fetchAnchor('j1')).toBeNull();
  });
});
