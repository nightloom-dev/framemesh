import type { JobInfo } from '@framemesh/protocol';
import { fixtures } from '@framemesh/protocol/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../api.ts';
import { createLiveSource, watchLive, type SocketLike } from './live.ts';
import { createReplaySource, eventLines, fetchReplayIndex, indexOf, type ReplayIndexResult } from './replay.ts';
import { resolveRun } from '../session-logic.ts';
import { ok, withTimeout, type SourceEvent } from './types.ts';

const ev = fixtures.events;
const hash = ev.frame_encrypted.payment_hash;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fakeFetch(routes: Record<string, () => Response>) {
  return vi.fn(async (url: string) => (routes[url] ?? (() => new Response('', { status: 404 })))());
}

describe('replay', () => {
  const jsonl = (es: object[]) => es.map((e) => JSON.stringify(e)).join('\n') + '\n';
  const base = '/replay/r1';

  it('emits reset and events in order with ts-based pauses, 1.5 s cap, speed multiplier', async () => {
    const e1 = { ...ev.job_state, ts: 1000 };
    const e2 = { ...ev.frame_assigned, ts: 1600 }; // pause 600
    const e3 = { ...ev.frame_paid, ts: 11_600 }; // pause 10 s -> cap
    const fetch = fakeFetch({ [`${base}/events.jsonl`]: () => new Response(jsonl([e1, e2, e3])) });
    const got: SourceEvent[] = [];
    const unsub = createReplaySource({ base, fetch }).subscribe((e) => got.push(e));
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toEqual([{ type: 'reset' }, e1]);
    await vi.advanceTimersByTimeAsync(599);
    expect(got).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toEqual([{ type: 'reset' }, e1, e2]);
    await vi.advanceTimersByTimeAsync(1499);
    expect(got).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toEqual([{ type: 'reset' }, e1, e2, e3]);
    unsub();
  });

  it('speed divides the pause, unsubscribe stops playback', async () => {
    const e1 = { ...ev.job_state, ts: 0 };
    const e2 = { ...ev.frame_assigned, ts: 1000 };
    const e3 = { ...ev.frame_paid, ts: 2000 };
    const fetch = fakeFetch({ [`${base}/events.jsonl`]: () => new Response(jsonl([e1, e2, e3])) });
    const got: SourceEvent[] = [];
    const unsub = createReplaySource({ base, fetch, speed: 4 }).subscribe((e) => got.push(e));
    await vi.advanceTimersByTimeAsync(250);
    expect(got).toHaveLength(3); // reset, e1, e2
    unsub();
    await vi.advanceTimersByTimeAsync(5000);
    expect(got).toHaveLength(3);
  });

  it('events.jsonl load failure goes to onError', async () => {
    const onError = vi.fn();
    createReplaySource({ base, fetch: fakeFetch({}) }).subscribe(() => {}, onError);
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('text/html response (Vite serves index.html with 200) -> "Replay recording not found"', async () => {
    const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    const fetch = fakeFetch({ [`${base}/events.jsonl`]: html, [`${base}/manifest.json`]: html });
    const onError = vi.fn();
    createReplaySource({ base, fetch }).subscribe(() => {}, onError);
    await vi.advanceTimersByTimeAsync(0);
    expect(onError.mock.calls[0]![0].message).toContain('Replay recording not found');
    await expect(createReplaySource({ base, fetch }).manifest()).rejects.toThrow('Replay recording not found');
  });

  it('refs with text/html and 404 on manifest/events -> "Replay recording not found"', async () => {
    const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    const nf = () => new Response('', { status: 404 });
    const fetch = fakeFetch({ [`${base}/refs/${hash}.json`]: html, [`${base}/manifest.json`]: nf });
    const s = createReplaySource({ base, fetch });
    await expect(s.refs(3, hash)).rejects.toThrow('Replay recording not found');
    await expect(s.manifest()).rejects.toThrow('Replay recording not found');
  });

  it('blob with text/html (SPA fallback) -> "Replay recording not found", not ciphertext', async () => {
    const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    const s = createReplaySource({ base, fetch: fakeFetch({ [`${base}/blobs/${hash}.bin`]: html }) });
    await expect(s.blob(3, hash)).rejects.toThrow('Replay recording not found');
  });

  it('manifest(): 404, html and broken JSON -> "Replay recording not found"; success: one request per source', async () => {
    const url = `${base}/manifest.json`;
    const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    for (const r of [() => new Response('', { status: 404 }), html, () => new Response('{oops')]) {
      await expect(createReplaySource({ base, fetch: fakeFetch({ [url]: r }) }).manifest()).rejects.toThrow('Replay recording not found');
    }
    const f = fakeFetch({ [url]: () => new Response(JSON.stringify(fixtures.replayManifest)) });
    const s = createReplaySource({ base, fetch: f });
    expect(await s.manifest()).toEqual(fixtures.replayManifest);
    expect((await s.manifest()).network).toEqual(fixtures.networkInfo);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('onError is not called after unsubscribe', async () => {
    const onError = vi.fn();
    const unsub = createReplaySource({ base, fetch: fakeFetch({}) }).subscribe(() => {}, onError);
    unsub();
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).not.toHaveBeenCalled();
  });

  it('outputs(): recording files from index.json; no field / no recording / 404 / html / not JSON -> []; one request, output.* is not requested', async () => {
    const idx = '/replay/index.json';
    const json = (o: unknown) => () => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
    const cases: [Record<string, () => Response>, string[]][] = [
      [{ [idx]: json({ default: 'r1', outputs: { r1: ['mp4', 'zip'] } }) }, ['mp4', 'zip']],
      [{ [idx]: json({ default: 'r1' }) }, []],
      [{ [idx]: json({ outputs: { other: ['zip'] } }) }, []],
      [{ [idx]: json({ outputs: { r1: 'zip' } }) }, []],
      [{ [idx]: json({ outputs: { r1: ['mp4', 'exe', 7] } }) }, ['mp4']],
      [{}, []],
      [{ [idx]: () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) }, []],
      [{ [idx]: () => new Response('nope') }, []],
    ];
    for (const [routes, want] of cases) {
      const fetch = fakeFetch(routes);
      const src = createReplaySource({ base, fetch });
      expect(await src.outputs()).toEqual(want);
      expect(await src.outputs()).toEqual(want);
      expect(fetch.mock.calls.map((c) => c[0])).toEqual([idx]);
    }
  });

  it('non-string default -> resolveRun gives null', async () => {
    const fetch = fakeFetch({ '/replay/index.json': () => new Response(JSON.stringify({ default: 7 })) });
    expect(resolveRun(null, indexOf(await fetchReplayIndex(fetch)))).toBeNull();
  });

  it('outputs(): with an explicit ?run= index.json is read by the same source and the recording name is decoded', async () => {
    const fetch = fakeFetch({ '/replay/index.json': () => new Response(JSON.stringify({ outputs: { 'a b': ['mp4'] } })) });
    expect(await createReplaySource({ base: '/replay/a%20b', fetch }).outputs()).toEqual(['mp4']);
  });

  it('outputs(): a passed-in index (already loaded by the session): no second index.json request', async () => {
    const fetch = fakeFetch({});
    const index = Promise.resolve<ReplayIndexResult>({ index: { default: 'r1', outputs: { r1: ['zip'] } } });
    expect(await createReplaySource({ base, fetch, index }).outputs()).toEqual(['zip']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fetchReplayIndex: object on success, null on 404, html, non-JSON and network failure', async () => {
    const html = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } });
    expect(await fetchReplayIndex(fakeFetch({ '/replay/index.json': () => new Response('{"default":"r1"}') }))).toEqual({ index: { default: 'r1' } });
    const routes: Record<string, () => Response>[] = [{}, { '/replay/index.json': html }];
    for (const r of routes) expect(await fetchReplayIndex(fakeFetch(r))).toBeNull();
    // 404 with a JSON body also means "no index"
    expect(await fetchReplayIndex(fakeFetch({ '/replay/index.json': () => new Response('{"default":"r1"}', { status: 404 }) }))).toBeNull();
  });

  it('fetchReplayIndex: load failure (network, 5xx, not JSON) is error, not null', async () => {
    expect(await fetchReplayIndex(() => Promise.reject(new Error('net')))).toEqual({ error: 'net' });
    expect(await fetchReplayIndex(fakeFetch({ '/replay/index.json': () => new Response('{}', { status: 503 }) }))).toEqual({ error: '/replay/index.json: HTTP 503' });
    expect(await fetchReplayIndex(fakeFetch({ '/replay/index.json': () => new Response('x') }))).toHaveProperty('error');
  });

  it('fetchReplayIndex: 502 with a proxy error page (text/html) is a load error, not "no index"', async () => {
    const r = await fetchReplayIndex(fakeFetch({ '/replay/index.json': () => new Response('<h1>Bad Gateway</h1>', { status: 502, headers: { 'content-type': 'text/html' } }) }));
    expect(r).toEqual({ error: '/replay/index.json: HTTP 502' });
  });

  it('fetchReplayIndex: an "error" key in the index file is a normal index', async () => {
    const r = await fetchReplayIndex(fakeFetch({ '/replay/index.json': () => new Response('{"default":"r1","error":5}') }));
    expect(r).toEqual({ index: { default: 'r1', error: 5 } });
    expect(indexOf(r)?.default).toBe('r1');
  });

  it('fetchReplayIndex: non-string default -> empty string (coerced separately from resolveRun)', async () => {
    const r = await fetchReplayIndex(fakeFetch({ '/replay/index.json': () => new Response('{"default":7}') }));
    expect(r).toEqual({ index: { default: '' } });
  });

  it('payment_hash not hex32 -> error, no request sent (blob and refs)', async () => {
    const fetch = fakeFetch({});
    const s = createReplaySource({ base, fetch });
    for (const bad of ['../../x', '0xdead', hash.toUpperCase(), `${hash}/..`, `../${hash}`, hash.slice(0, -2), '']) {
      await expect(s.blob(3, bad), bad).rejects.toThrow('bad payment_hash');
      await expect(s.refs(3, bad), bad).rejects.toThrow('bad payment_hash');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('blob, refs (404 → null) and network from manifest', async () => {
    const fetch = fakeFetch({
      [`${base}/blobs/${hash}.bin`]: () => new Response(new Uint8Array([1, 2, 3])),
      [`${base}/refs/${hash}.json`]: () => new Response(JSON.stringify(fixtures.frameRefs)),
      [`${base}/manifest.json`]: () => new Response(JSON.stringify(fixtures.replayManifest)),
    });
    const s = createReplaySource({ base, fetch });
    expect([...(await s.blob(3, hash))]).toEqual([1, 2, 3]);
    expect(await s.refs(3, hash)).toEqual(fixtures.frameRefs);
    expect(await s.refs(3, '0x' + 'ab'.repeat(32))).toBeNull();
  });
});

describe('live', () => {
  function setup(routes: Record<string, () => Response> = {}) {
    const socks: (SocketLike & { path: string; closed: boolean })[] = [];
    const createSocket = (path: string) => {
      const s = { path, closed: false, onopen: null, onmessage: null, onclose: null, close() { this.closed = true; } } as SocketLike & { path: string; closed: boolean };
      socks.push(s);
      return s;
    };
    const src = createLiveSource({ jobId: 'j1', createSocket, fetch: fakeFetch(routes), reconnectMs: 500 });
    return { src, socks };
  }

  it('reset on open, events are parsed, reconnect sends reset again', () => {
    const { src, socks } = setup();
    const got: SourceEvent[] = [];
    const unsub = src.subscribe((e) => got.push(e));
    expect(socks[0]!.path).toBe('/ws/jobs/j1');
    socks[0]!.onopen!();
    socks[0]!.onmessage!({ data: JSON.stringify(ev.job_state) });
    expect(got).toEqual([{ type: 'reset' }, ev.job_state]);
    socks[0]!.onclose!();
    vi.advanceTimersByTime(499);
    expect(socks).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(socks).toHaveLength(2);
    socks[1]!.onopen!();
    expect(got.at(-1)).toEqual({ type: 'reset' });
    unsub();
    expect(socks[1]!.closed).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(socks).toHaveLength(2);
  });

  describe('watchLive', () => {
    const watch = (getInfo: (signal: AbortSignal) => Promise<JobInfo | null>) => {
      const { src, socks } = setup();
      const onNotFound = vi.fn();
      const onInfo = vi.fn();
      const unsub = watchLive(src, getInfo, { onEvent: () => {}, onError: () => {}, onInfo, onNotFound });
      return { socks, onNotFound, onInfo, unsub };
    };
    const reconnects = async (socks: { onclose: (() => void) | null }[]) => {
      for (let n = 0; n < 5; n++) { socks.at(-1)!.onclose?.(); await vi.advanceTimersByTimeAsync(1000); }
    };

    it('404 on JobInfo: unsubscribe, no new sockets, onNotFound once', async () => {
      let reject!: (e: unknown) => void;
      const { socks, onNotFound } = watch(() => new Promise((_, r) => (reject = r)));
      socks[0]!.onclose!(); // socket closed before the answer: a reconnect timer is pending
      reject(new HttpError('job not found', 404));
      await vi.advanceTimersByTimeAsync(0);
      expect(onNotFound).toHaveBeenCalledOnce();
      expect(socks[0]!.closed).toBe(true);
      socks[0]!.onclose?.();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(socks).toHaveLength(1);
      expect(onNotFound).toHaveBeenCalledOnce();
    });

    it('502 or network drop: reconnects continue, onNotFound not called', async () => {
      for (const err of [new HttpError('Request failed (HTTP 502).', 502), new Error('Cannot reach the coordinator.')]) {
        const { socks, onNotFound, unsub } = watch(() => Promise.reject(err));
        await vi.advanceTimersByTimeAsync(0);
        await reconnects(socks);
        expect(socks.length).toBeGreaterThan(3);
        expect(onNotFound).not.toHaveBeenCalled();
        unsub();
      }
    });

    it('unsubscribe before the 404 answer: onNotFound not called, no more sockets', async () => {
      let reject!: (e: unknown) => void;
      const { socks, onNotFound, unsub } = watch(() => new Promise((_, r) => (reject = r)));
      unsub();
      reject(new HttpError('job not found', 404));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(onNotFound).not.toHaveBeenCalled();
      expect(socks).toHaveLength(1);
    });

    it('unsubscribe before the JobInfo answer: onInfo not called', async () => {
      let resolve!: (i: JobInfo) => void;
      const { onInfo, unsub } = watch(() => new Promise<JobInfo>((r) => (resolve = r)));
      unsub();
      resolve(fixtures.jobInfo);
      await vi.advanceTimersByTimeAsync(0);
      expect(onInfo).not.toHaveBeenCalled();
    });

    it('JobInfo with no answer for 8 s: request aborted, onInfo and onNotFound not called, WS stays up', async () => {
      let signal!: AbortSignal;
      const { socks, onInfo, onNotFound } = watch((s) => ((signal = s), new Promise<JobInfo>((_, r) => s.addEventListener('abort', () => r(new Error('aborted'))))));
      await vi.advanceTimersByTimeAsync(7999);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      expect(onInfo).not.toHaveBeenCalled();
      expect(onNotFound).not.toHaveBeenCalled();
      expect(socks[0]!.closed).toBe(false);
    });

    it('JobInfo answered before the timeout is unaffected', async () => {
      const { onInfo } = watch(() => new Promise<JobInfo>((r) => setTimeout(() => r(fixtures.jobInfo), 7000)));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(onInfo).toHaveBeenCalledWith(fixtures.jobInfo);
    });

    it('JobInfo arrives in onInfo', async () => {
      const { onInfo } = watch(() => Promise.resolve(fixtures.jobInfo));
      await vi.advanceTimersByTimeAsync(0);
      expect(onInfo).toHaveBeenCalledWith(fixtures.jobInfo);
    });
  });

  it('broken message goes to onError and does not break the stream', () => {
    const { src, socks } = setup();
    const onError = vi.fn();
    const got: SourceEvent[] = [];
    src.subscribe((e) => got.push(e), onError);
    socks[0]!.onmessage!({ data: 'not json' });
    expect(onError).toHaveBeenCalledOnce();
    expect(got).toEqual([]);
  });

  it('a consumer exception is not treated as a parse error', () => {
    const { src, socks } = setup();
    const onError = vi.fn();
    src.subscribe(() => { throw new Error('consumer'); }, onError);
    expect(() => socks[0]!.onmessage!({ data: JSON.stringify(ev.job_state) })).toThrow('consumer');
    expect(onError).not.toHaveBeenCalled();
  });

  it('payment_hash not hex32 -> error, no request sent (blob and refs)', async () => {
    const fetch = fakeFetch({});
    const src = createLiveSource({ jobId: 'j1', createSocket: () => { throw new Error('no socket'); }, fetch });
    for (const bad of ['../../x', '0xdead', hash.toUpperCase(), `${hash}&x=1`, `../${hash}`, hash.slice(0, -2)]) {
      await expect(src.blob(3, bad), bad).rejects.toThrow('bad payment_hash');
      await expect(src.refs(3, bad), bad).rejects.toThrow('bad payment_hash');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('jobId is encoded in paths (socket and HTTP)', async () => {
    const urls: string[] = [];
    const fetch = vi.fn(async (u: string) => (urls.push(u), new Response('{}')));
    const paths: string[] = [];
    const src = createLiveSource({ jobId: 'a/b', createSocket: (p) => (paths.push(p), { onopen: null, onmessage: null, onclose: null, close() {} }), fetch });
    const unsub = src.subscribe(() => {});
    await src.blob(1, hash);
    await src.refs(1, hash);
    unsub();
    expect(paths).toEqual(['/ws/jobs/a%2Fb']);
    expect(urls).toEqual([`/api/frames/a%2Fb/1?h=${hash}`, `/api/jobs/a%2Fb/refs/1?h=${hash}`]);
  });

  it('HTTP: blob, refs 404 → null', async () => {
    const { src } = setup({
      [`/api/frames/j1/3?h=${hash}`]: () => new Response(new Uint8Array([9])),
      [`/api/jobs/j1/refs/3?h=${hash}`]: () => new Response(JSON.stringify(fixtures.frameRefs)),
    });
    expect([...(await src.blob(3, hash))]).toEqual([9]);
    expect(await src.refs(3, hash)).toEqual(fixtures.frameRefs);
    expect(await src.refs(4, hash)).toBeNull();
  });
});

describe('eventLines', () => {
  it('skips only a truncated last line', () => {
    expect(eventLines('{"a":1}\n{"b":2}\n')).toEqual(['{"a":1}', '{"b":2}']);
    expect(eventLines('{"a":1}\n{"b":')).toEqual(['{"a":1}']);
    expect(eventLines('{"a":1}\n{"b":2}')).toEqual(['{"a":1}', '{"b":2}']); // a complete line without a trailing \n is kept
    expect(eventLines('{"a":\n{"b":2}\n')).toEqual(['{"a":', '{"b":2}']); // a broken line in the middle is not a tail: the recording is invalid
    expect(eventLines('')).toEqual([]);
  });
});

describe('source request timeout (blob, refs)', () => {
  const hash2 = '0x' + 'cd'.repeat(32);
  /** fetch: hash hangs until abort (like the real one), everything else answers at once */
  const hanging = (hang: string) => {
    const signals: AbortSignal[] = [];
    const fetch = vi.fn((url: string, init?: { signal?: AbortSignal }) => {
      if (!url.includes(hang)) return Promise.resolve(new Response(url.includes('refs') ? '{"x":1}' : 'ct'));
      const s = init!.signal!;
      signals.push(s);
      return new Promise<Response>((_, rej) => s.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    });
    return { fetch, signals };
  };
  const live = (fetch: ReturnType<typeof hanging>['fetch']) => createLiveSource({ jobId: 'j1', createSocket: () => { throw new Error('no socket'); }, fetch });
  const replay = (fetch: ReturnType<typeof hanging>['fetch']) => createReplaySource({ base: '/replay/r1', fetch });

  for (const [name, make] of [['live', live], ['replay', replay]] as const) {
    for (const op of ['blob', 'refs'] as const) {
      it(`${name}.${op}: no answer for 30 s: error "request timed out", request aborted, another frame checked`, async () => {
        const { fetch, signals } = hanging(hash);
        const src = make(fetch);
        const stuck = src[op](1, hash);
        const caught = stuck.catch((e: Error) => e);
        await expect(src[op](2, hash2)).resolves.not.toBeNull(); // another frame is unaffected
        await vi.advanceTimersByTimeAsync(29_999);
        expect(signals[0]!.aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(signals[0]!.aborted).toBe(true);
        expect(await caught).toEqual(new Error('request timed out'));
      });
      it(`${name}.${op}: an answer before the timeout is unaffected by the timer`, async () => {
        const fetch = vi.fn(async (url: string) => {
          await new Promise((r) => setTimeout(r, 29_000));
          return new Response(url.includes('refs') ? '{"x":1}' : 'ct');
        });
        const p = make(fetch)[op](1, hash);
        await vi.advanceTimersByTimeAsync(29_000);
        await expect(p).resolves.not.toBeNull();
        expect(vi.getTimerCount()).toBe(0);
      });
    }
  }

  const slow = (ms: number, hang = 0) => {
    let inFlight = 0, peak = 0, n = 0;
    const fetch = vi.fn((_u: string, init?: { signal?: AbortSignal }) => {
      const hung = n++ < hang;
      inFlight++;
      peak = Math.max(peak, inFlight);
      return new Promise<Response>((res, rej) => {
        const t = hung ? undefined : setTimeout(() => (inFlight--, res(new Response('ct'))), ms);
        init!.signal!.addEventListener('abort', () => (clearTimeout(t), inFlight--, rej(new Error('aborted'))));
      });
    });
    return { fetch, peak: () => peak };
  };
  const hashes = Array.from({ length: 12 }, (_, i) => '0x' + i.toString(16).padStart(2, '0').repeat(32));

  for (const [name, make] of [['live', live], ['replay', replay]] as const) {
    it(`${name}: 12 blobs at once, 20 s each: at most 4 in flight, timeout from start, all succeed`, async () => {
      const { fetch, peak } = slow(20_000);
      const src = make(fetch);
      const all = Promise.all(hashes.map((h, k) => src.blob(k, h)));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await all).toHaveLength(12);
      expect(peak()).toBe(4);
    });

    it(`${name}: hung requests (all 4 slots) free their slots on timeout, the queue moves on`, async () => {
      const { fetch } = slow(1000, 4);
      const src = make(fetch);
      const results = hashes.slice(0, 8).map((h, k) => src.blob(k, h).then(() => 'ok', (e: Error) => e.message));
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await Promise.all(results)).toEqual([...Array(4).fill('request timed out'), ...Array(4).fill('ok')]);
    });
  }

  it('withTimeout: a run that ignores the signal and never settles is rejected on timeout', async () => {
    const caught = withTimeout(1000, () => new Promise<never>(() => {})).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await caught).toEqual(new Error('request timed out'));
    expect(vi.getTimerCount()).toBe(0);
  });
});

it('ok: error text is the path without host and query (it ends up in the frame cell)', async () => {
  const res = Object.defineProperty(new Response('', { status: 500 }), 'url', { value: 'https://stand.example/api/frames/j1/3?h=0xab' });
  await expect(ok(res)).rejects.toThrow(/^\/api\/frames\/j1\/3: HTTP 500$/);
  await expect(ok(new Response('', { status: 404 }))).rejects.toThrow('request: HTTP 404');
});
