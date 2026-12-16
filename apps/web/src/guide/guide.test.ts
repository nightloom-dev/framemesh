import { describe, expect, it, vi } from 'vitest';
import { summarizeMetrics } from '@framemesh/protocol';
import { ADDON_LIMITS, addonSteps, JUDGE_STEPS, loadDefaultMetrics, parseMetricsJsonl, parseSteps, stageCells, STEP_COUNT, toggleStep } from './guide.ts';

const row = '{"k":0,"worker":"w1","render_ms":2626,"encrypt_ms":7,"payment_ms":107,"verify_ms":12,"blob_bytes":1,"fee":750000,"verdict":"PASS"}';

describe('parseMetricsJsonl', () => {
  it('skips blank lines and feeds summarizeMetrics', () => {
    const rows = parseMetricsJsonl(`${row}\n\n${row.replace('PASS', 'TILE_FAIL')}\n`)!;
    const s = summarizeMetrics(rows);
    expect(s.frames).toBe(2);
    expect(s.success_rate).toBe(0.5);
    expect(s.render_ms.p50).toBe(2626);
  });
  it('html fallback and empty text mean no run', () => {
    expect(parseMetricsJsonl('<!doctype html><html>')).toBeNull();
    expect(parseMetricsJsonl('\n\n')).toBeNull();
  });
  it('broken line throws', () => {
    expect(() => parseMetricsJsonl('{oops')).toThrow();
  });
});

describe('steps', () => {
  it('garbage gives all unchecked, toggle round-trips through JSON', () => {
    expect(parseSteps('nope')).toEqual([false, false, false, false, false]);
    expect(parseSteps(null)).toHaveLength(5);
    const on = toggleStep(parseSteps(null), 2);
    expect(parseSteps(JSON.stringify(on))).toEqual([false, false, true, false, false]);
    expect(toggleStep(on, 2)).toEqual(parseSteps(null));
  });
});

describe('loadDefaultMetrics', () => {
  const resp = (body: string, type: string, status = 200) => new Response(body, { status, headers: { 'content-type': type } });
  it('reads default run', async () => {
    const f = (async (u: string) => (u === '/replay/index.json' ? resp('{"default":"r1"}', 'application/json') : u === '/replay/r1/metrics.jsonl' ? resp(row, 'text/plain') : resp('', 'text/plain', 404))) as typeof fetch;
    const r = await loadDefaultMetrics(f);
    expect(r?.run).toBe('r1');
    expect(r?.rows.length).toBe(1);
  });
  it('index.json: 404 is no run, network failure and broken JSON throw', async () => {
    expect(await loadDefaultMetrics((async () => resp('', 'text/plain', 404)) as typeof fetch)).toBeNull();
    await expect(loadDefaultMetrics((() => Promise.reject(new Error('net down'))) as typeof fetch)).rejects.toThrow('net down');
    await expect(loadDefaultMetrics((async () => resp('{broken', 'application/json')) as typeof fetch)).rejects.toThrow();
  });
  it('index.json: 502 with an html body is a load error, not a missing index', async () => {
    await expect(loadDefaultMetrics((async () => resp('<h1>Bad Gateway</h1>', 'text/html', 502)) as typeof fetch)).rejects.toThrow('HTTP 502');
  });
  it('index.json with an "error" key reads as a normal index', async () => {
    const f = (async (u: string) => (u === '/replay/index.json' ? resp('{"default":"r1","error":5}', 'application/json') : resp(row, 'text/plain'))) as typeof fetch;
    expect((await loadDefaultMetrics(f))?.run).toBe('r1');
  });
  it('metrics.jsonl без ответа: ошибка через 30 с, не раньше, запрос прерван', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const f = ((u: string, init?: RequestInit) => {
        if (u === '/replay/index.json') return Promise.resolve(resp('{"default":"r1"}', 'application/json'));
        signal = init?.signal ?? undefined;
        return new Promise<never>(() => {});
      }) as typeof fetch;
      let err: Error | undefined;
      loadDefaultMetrics(f).catch((e: Error) => (err = e));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(err).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(err?.message).toBe('request timed out');
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it('html 200 for missing metrics means no run', async () => {
    const f = (async (u: string) => (u === '/replay/index.json' ? resp('{"default":"r1"}', 'application/json') : resp('<!doctype html>', 'text/html'))) as typeof fetch;
    expect(await loadDefaultMetrics(f)).toBeNull();
  });
});

describe('stageCells', () => {
  it('rounds fractions, shows dash when not measured', () => {
    expect(stageCells({ p50: 11.7349, p95: 13.2 })).toEqual(['12', '13']);
    expect(stageCells({ p50: 0, p95: 0 })).toEqual(['—', '—']);
  });
});

describe('addonSteps', () => {
  it('puts the page origin into the Coordinator URL step', () => {
    const steps = addonSteps('https://stand.example');
    expect(steps.filter((t) => t.includes('https://stand.example'))).toHaveLength(1);
    expect(steps.some((t) => t.includes('live FrameMesh stand') && t.includes('Replay-only'))).toBe(true);
    expect(steps.some((t) => t.includes('Install from Disk'))).toBe(true);
    expect(ADDON_LIMITS).toMatch(/48 frames.*256/);
  });
});

describe('JUDGE_STEPS', () => {
  it('5 шагов, адреса по ADR-0021', () => {
    expect(JUDGE_STEPS.map((s) => s.href)).toEqual(['/app/new', '/app/renders', '/app/renders', '/app/renders', '/app/renders']);
    expect(STEP_COUNT).toBe(5);
  });
});
