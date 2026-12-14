import { fixtures } from '@framemesh/protocol/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mp4Plan, pollAnchor } from './anchor.ts';

const json = (body: unknown) => new Response(JSON.stringify(body));
const job = (status: 'pending' | 'committed') => ({ anchor: { tx_hash: fixtures.anchorResponse.tx_hash, status } });

describe('anchor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('mp4Plan', () => {
    expect(mp4Plan(false, false)).toBe('none');
    expect(mp4Plan(false, true)).toBe('none');
    expect(mp4Plan(true, false)).toBe('player');
    expect(mp4Plan(true, true)).toBe('unavailable');
    // Replay: hasSource = файл mp4 есть в индексе записи
    const replayFiles = (outputs: string[]) => outputs.includes('mp4');
    expect(mp4Plan(replayFiles(['mp4', 'zip']), false)).toBe('player');
    expect(mp4Plan(replayFiles(['zip']), false)).toBe('none');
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
});
