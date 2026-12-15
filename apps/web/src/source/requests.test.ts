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

  it('освободился один слот и пришёл новый вызов — в полёте по-прежнему 4, не 5', async () => {
    const g = gated();
    const limit = createLimiter(4);
    for (let i = 0; i < 5; i++) void limit(g.task(i));
    await vi.advanceTimersByTimeAsync(0);
    g.finish[0]!(); // слот передан пятому
    await vi.advanceTimersByTimeAsync(0);
    expect(g.active()).toBe(4);
    void limit(g.task(5)); // новый вызов: свободных слотов нет
    await vi.advanceTimersByTimeAsync(0);
    expect(g.started).toEqual([0, 1, 2, 3, 4]);
    expect(g.peak()).toBe(4);
  });

  it('очередь FIFO', async () => {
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

describe('очередь источника: не больше 4 запросов blob/refs', () => {
  for (const [name, make] of [['live', live], ['replay', replay]] as const) {
    for (const op of ['blob', 'refs'] as const) {
      it(`${name}.${op}: 12 вызовов, пик в полёте 4`, async () => {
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
  it('run отклоняется на abort синхронно: ошибка именно «request timed out»', async () => {
    const caught = withTimeout(1000, (s) => new Promise<never>((_, r) => s.addEventListener('abort', () => r(new Error('aborted'))))).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await caught).toEqual(new Error('request timed out'));
  });
});

describe('срок index, manifest, events Replay', () => {
  it('index без ответа 8 с — error «request timed out»', async () => {
    let r: unknown;
    void fetchReplayIndex(never).then((x) => (r = x));
    await vi.advanceTimersByTimeAsync(7999);
    expect(r).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(r).toEqual({ error: 'request timed out' });
  });

  it('manifest без ответа 8 с — ошибка с именем файла; network() то же', async () => {
    const src = replay(never);
    const m = src.manifest().catch((e: Error) => e);
    const n = src.network().catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(8000);
    expect(await m).toEqual(new Error('/replay/r1/manifest.json: request timed out'));
    expect(await n).toEqual(await m);
  });

  it('events.jsonl без ответа 30 с — onError, событий нет', async () => {
    const onError = vi.fn(), onEvent = vi.fn();
    replay(never).subscribe(onEvent, onError);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onError).toHaveBeenCalledWith(new Error('/replay/r1/events.jsonl: request timed out'));
    expect(onEvent).not.toHaveBeenCalled();
  });
});

describe('watchLive: повтор JobInfo', () => {
  const watch = (getInfo: (s: AbortSignal) => Promise<JobInfo | null>) => {
    const h = { onEvent: vi.fn(), onError: vi.fn(), onInfo: vi.fn(), onNotFound: vi.fn() };
    const unsub = watchLive(live(never), getInfo, h);
    return { h, unsub };
  };
  const hang = (s: AbortSignal) => new Promise<JobInfo>((_, r) => s.addEventListener('abort', () => r(new Error('aborted'))));

  it('таймаут -> один повтор через 5 с -> onInfo', async () => {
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

  it('повтор тоже упал — третьего запроса нет', async () => {
    const getInfo = vi.fn(() => Promise.reject(new Error('net')));
    watch(getInfo);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getInfo).toHaveBeenCalledTimes(2);
  });

  it('404 — повтора нет', async () => {
    const getInfo = vi.fn(() => Promise.reject(new HttpError('nf', 404)));
    const { h } = watch(getInfo);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getInfo).toHaveBeenCalledTimes(1);
    expect(h.onNotFound).toHaveBeenCalledOnce();
  });

  it('отписка до сбоя JobInfo (запрос ещё висит) — повтора нет, getInfo один раз', async () => {
    let reject!: (e: unknown) => void;
    const getInfo = vi.fn(() => new Promise<JobInfo>((_, r) => (reject = r)));
    const { unsub } = watch(getInfo);
    unsub();
    reject(new Error('net'));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0); // повтор даже не заведён
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getInfo).toHaveBeenCalledTimes(1);
  });

  it('отписка прерывает висящий JobInfo', async () => {
    let signal!: AbortSignal;
    const { unsub } = watch((s) => ((signal = s), hang(s)));
    unsub();
    expect(signal.aborted).toBe(true);
  });

  it('отписка до повтора — повтора нет', async () => {
    const getInfo = vi.fn(() => Promise.reject(new Error('net')));
    const { unsub } = watch(getInfo);
    await vi.advanceTimersByTimeAsync(1000);
    unsub();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getInfo).toHaveBeenCalledTimes(1);
  });
});

describe('отписка источника отменяет его запросы', () => {
  for (const [name, make] of [['live', live], ['replay', replay]] as const) for (const op of ['blob', 'refs'] as const) {
    it(`${name}.${op}: 4 в полёте и 4 в очереди — после отписки прерваны, очередь не стартует, ошибка AbortedError, новый источник работает`, async () => {
      const signals: AbortSignal[] = [];
      const fetch: FetchFn = (_u, init) => (signals.push(init!.signal!), never(_u, init));
      const src = make(fetch);
      const unsub = src.subscribe(() => {}, () => {});
      await vi.advanceTimersByTimeAsync(0); // replay: events.jsonl в полёте
      const results = hashes.slice(0, 8).map((h, k) => src[op](k, h).catch((e: Error) => e));
      await vi.advanceTimersByTimeAsync(1000);
      const started = signals.length;
      unsub();
      const errs = await Promise.all(results);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(signals.every((s) => s.aborted)).toBe(true);
      expect(signals.length).toBe(started); // очередь не доедает трафик
      expect(errs.every((e) => e instanceof AbortedError)).toBe(true);
      // новый источник не затронут
      const ok = make(async () => new Response(op === 'refs' ? 'null' : 'ct'));
      await expect(ok[op](0, hashes[0]!)).resolves.toEqual(op === 'refs' ? null : new TextEncoder().encode('ct'));
    });
  }

  it('live.network: запрос в полёте прерывается отпиской, ошибка AbortedError', async () => {
    let signal: AbortSignal | undefined;
    const src = live((u, init) => ((signal = init!.signal), never(u, init)));
    const unsub = src.subscribe(() => {}, () => {});
    const n = src.network().catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(0);
    expect(signal!.aborted).toBe(false);
    unsub();
    expect(signal!.aborted).toBe(true);
    expect(await n).toBeInstanceOf(AbortedError);
  });

  it('replay: manifest в полёте прерывается отпиской без unhandled rejection', async () => {
    const src = replay(never);
    const unsub = src.subscribe(() => {}, () => {});
    const m = src.manifest().catch((e: Error) => e);
    unsub();
    expect(await m).toBeInstanceOf(AbortedError);
  });

  it('replay: ошибка отменённого events.jsonl не уходит в onError', async () => {
    const onError = vi.fn();
    const unsub = replay(never).subscribe(() => {}, onError);
    await vi.advanceTimersByTimeAsync(0);
    unsub();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onError).not.toHaveBeenCalled();
  });
});
