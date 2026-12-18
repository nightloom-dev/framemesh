import type { JobInfo } from '@framemesh/protocol';
import { fixtures } from '@framemesh/protocol/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../api.ts';
import { createLiveSource, watchLive, type SocketLike } from './live.ts';
import { createReplaySource, fetchReplayIndex } from './replay.ts';
import { AbortedError, createLimiter, withTimeout, type FetchFn } from './types.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const hashes = Array.from({ length: 12 }, (_, i) => '0x' + i.toString(16).padStart(2, '0').repeat(32));
const sock = (): SocketLike => ({ onopen: null, onmessage: null, onclose: null, close() {} });
const live = (fetch: FetchFn) => createLiveSource({ jobId: 'j1', createSocket: sock, fetch });
const replay = (fetch: FetchFn) => createReplaySource({ base: '/replay/r1', fetch });
const never: FetchFn = (_u, init) => new Promise((_, rej) => init!.signal!.addEventListener('abort', () => rej(new Error('aborted'))));

describe('createLimiter', () => {
  const gated = () => {
    let active = 0, peak = 0;
    const started: number[] = [];
    const finish: (() => void)[] = [];
    const task = (i: number) => async () => {
      started.push(i);
      peak = Math.max(peak, ++active);
      await new Promise<void>((r) => (finish[i] = r));
      active--;
    };
    return { task, started, finish, peak: () => peak, active: () => active };
  };

  it('one slot freed and a new call arrived: still 4 in flight, not 5', async () => {
    const g = gated();
    const limit = createLimiter(4);
    for (let i = 0; i < 5; i++) void limit(g.task(i));
    await vi.advanceTimersByTimeAsync(0);
    g.finish[0]!(); // slot handed to the fifth
    await vi.advanceTimersByTimeAsync(0);
    expect(g.active()).toBe(4);
    void limit(g.task(5)); // new call: no free slots
    await vi.advanceTimersByTimeAsync(0);
    expect(g.started).toEqual([0, 1, 2, 3, 4]);
    expect(g.peak()).toBe(4);
  });

  it('queue is FIFO', async () => {
    const g = gated();
    const limit = createLimiter(1);
    for (let i = 0; i < 4; i++) void limit(g.task(i));
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(0);
      g.finish[i]!();
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(g.started).toEqual([0, 1, 2, 3]);
  });
});

describe('source queue: at most 4 blob/refs requests', () => {
  for (const [name, make] of [['live', live], ['replay', replay]] as const) {
    for (const op of ['blob', 'refs'] as const) {
      it(`${name}.${op}: 12 calls, peak in flight 4`, async () => {
        let inFlight = 0, peak = 0;
        const fetch: FetchFn = (url) => {
          peak = Math.max(peak, ++inFlight);
          return new Promise((r) => setTimeout(() => (inFlight--, r(new Response(url.includes('refs') ? 'null' : 'ct'))), 1000));
        };
        const src = make(fetch);
        const all = Promise.all(hashes.map((h, k) => src[op](k, h)));
        await vi.advanceTimersByTimeAsync(10_000);
        await all;
        expect(peak).toBe(4);
      });
    }
  }
});

describe('withTimeout', () => {
  it('run rejects synchronously on abort: the error is exactly "request timed out"', async () => {
    const caught = withTimeout(1000, (s) => new Promise<never>((_, r) => s.addEventListener('abort', () => r(new Error('aborted'))))).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await caught).toEqual(new Error('request timed out'));
  });
});

describe('Replay index, manifest, events timeouts', () => {
  it('index with no answer for 8 s: error "request timed out"', async () => {
    let r: unknown;
    void fetchReplayIndex(never).then((x) => (r = x));
    await vi.advanceTimersByTimeAsync(7999);
    expect(r).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(r).toEqual({ error: 'request timed out' });
  });

  it('manifest with no answer for 8 s: error naming the file', async () => {
    const src = replay(never);
    const m = src.manifest().catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await m).toEqual(new Error('/replay/r1/manifest.json: request timed out'));
  });

  it('events.jsonl with no answer for 30 s: onError, no events', async () => {
    const onError = vi.fn(), onEvent = vi.fn();
    replay(never).subscribe(onEvent, onError);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onError).toHaveBeenCalledWith(new Error('/replay/r1/events.jsonl: request timed out'));
    expect(onEvent).not.toHaveBeenCalled();
  });
});

describe('watchLive: JobInfo retry', () => {
  const watch = (getInfo: (s: AbortSignal) => Promise<JobInfo | null>) => {
    const h = { onEvent: vi.fn(), onError: vi.fn(), onInfo: vi.fn(), onNotFound: vi.fn() };
    const unsub = watchLive(live(never), getInfo, h);
    return { h, unsub };
  };
  const hang = (s: AbortSignal) => new Promise<JobInfo>((_, r) => s.addEventListener('abort', () => r(new Error('aborted'))));

  it('timeout -> one retry after 5 s -> onInfo', async () => {
    const getInfo = vi.fn().mockImplementationOnce(hang).mockResolvedValue(fixtures.jobInfo);
    const { h } = watch(getInfo);
    await vi.advanceTimersByTimeAsync(8000);
    expect(getInfo).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4999);
    expect(getInfo).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(getInfo).toHaveBeenCalledTimes(2);
    expect(h.onInfo).toHaveBeenCalledWith(fixtures.jobInfo);
  });

  it('retry fails too: no third request', async () => {
    const getInfo = vi.fn(() => Promise.reject(new Error('net')));
    watch(getInfo);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getInfo).toHaveBeenCalledTimes(2);
  });

  it('404: no retry', async () => {
    const getInfo = vi.fn(() => Promise.reject(new HttpError('nf', 404)));
    const { h } = watch(getInfo);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getInfo).toHaveBeenCalledTimes(1);
    expect(h.onNotFound).toHaveBeenCalledOnce();
  });

  it('unsubscribe before JobInfo fails (request still pending): no retry, getInfo once', async () => {
    let reject!: (e: unknown) => void;
    const getInfo = vi.fn(() => new Promise<JobInfo>((_, r) => (reject = r)));
    const { unsub } = watch(getInfo);
    unsub();
    reject(new Error('net'));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0); // the retry is not even scheduled
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getInfo).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe aborts a pending JobInfo', async () => {
    let signal!: AbortSignal;
    const { unsub } = watch((s) => ((signal = s), hang(s)));
    unsub();
    expect(signal.aborted).toBe(true);
  });

  it('unsubscribe before the retry: no retry', async () => {
    const getInfo = vi.fn(() => Promise.reject(new Error('net')));
    const { unsub } = watch(getInfo);
    await vi.advanceTimersByTimeAsync(1000);
    unsub();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getInfo).toHaveBeenCalledTimes(1);
  });
});

describe('source unsubscribe cancels its requests', () => {
  for (const [name, make] of [['live', live], ['replay', replay]] as const) for (const op of ['blob', 'refs'] as const) {
    it(`${name}.${op}: 4 in flight and 4 queued: aborted after unsubscribe, the queue does not start, AbortedError, a new source works`, async () => {
      const signals: AbortSignal[] = [];
      const fetch: FetchFn = (_u, init) => (signals.push(init!.signal!), never(_u, init));
      const src = make(fetch);
      const unsub = src.subscribe(() => {}, () => {});
      await vi.advanceTimersByTimeAsync(0); // replay: events.jsonl in flight
      const results = hashes.slice(0, 8).map((h, k) => src[op](k, h).catch((e: Error) => e));
      await vi.advanceTimersByTimeAsync(1000);
      const started = signals.length;
      unsub();
      const errs = await Promise.all(results);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(signals.every((s) => s.aborted)).toBe(true);
      expect(signals.length).toBe(started); // the queue does not drain into traffic
      expect(errs.every((e) => e instanceof AbortedError)).toBe(true);
      // a new source is unaffected
      const ok = make(async () => new Response(op === 'refs' ? 'null' : 'ct'));
      await expect(ok[op](0, hashes[0]!)).resolves.toEqual(op === 'refs' ? null : new TextEncoder().encode('ct'));
    });
  }

  it('replay: an in-flight manifest is aborted by unsubscribe without an unhandled rejection', async () => {
    const src = replay(never);
    const unsub = src.subscribe(() => {}, () => {});
    const m = src.manifest().catch((e: Error) => e);
    unsub();
    expect(await m).toBeInstanceOf(AbortedError);
  });

  it('replay: a cancelled events.jsonl error does not reach onError', async () => {
    const onError = vi.fn();
    const unsub = replay(never).subscribe(() => {}, onError);
    await vi.advanceTimersByTimeAsync(0);
    unsub();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onError).not.toHaveBeenCalled();
  });
});
