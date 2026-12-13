import { fixtures } from '@framemesh/protocol/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { explorerUrl, pollAnchor, postAnchor, replayOutputs } from './anchor.ts';

const json = (body: unknown) => new Response(JSON.stringify(body));
const job = (status: 'pending' | 'committed') => ({ anchor: { tx_hash: fixtures.anchorResponse.tx_hash, status } });

describe('anchor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('explorerUrl подставляет tx', () => {
    expect(explorerUrl('https://pudge.explorer.nervos.org/transaction/{tx}', '0xab')).toBe('https://pudge.explorer.nervos.org/transaction/0xab');
  });

  it('postAnchor: POST и tx_hash', async () => {
    const f = vi.fn(async () => json(fixtures.anchorResponse));
    expect(await postAnchor('j1', f as never)).toEqual(fixtures.anchorResponse);
    expect(f).toHaveBeenCalledWith('/api/jobs/j1/anchor', { method: 'POST' });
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
