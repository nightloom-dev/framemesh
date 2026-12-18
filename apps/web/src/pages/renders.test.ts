import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEMO_SCENES, type JobInfo } from '@framemesh/protocol';
import { HttpError } from '../api.ts';
import type { RenderEntry } from '../renders-history.ts';
import { buildRows, filterCounts, loadStatuses, matchesFilter, replayRuns, scenePreview, summarize, watchStatuses, type StatusResult } from './renders.ts';

afterEach(() => vi.useRealTimers());

const entry = (id: string, scene: RenderEntry['scene'] = 'upload'): RenderEntry => ({ job_id: id, scene, created_at: '2026-12-16T10:42:30Z' });
const info = { job_id: 'a', scene: 'neon-fiber-crystal', status: 'running', frames: 24, price: 15_000_000, verified: 7, verdicts: [] } as JobInfo;

describe('buildRows', () => {
  it('ok / forgotten / unavailable / loading', () => {
    const st: Record<string, StatusResult> = { a: { kind: 'ok', info }, b: { kind: 'forgotten' }, c: { kind: 'unavailable' } };
    const rows = buildRows([entry('a', 'neon-fiber-crystal'), entry('b'), entry('c'), entry('d')], st);
    expect(rows[0]).toMatchObject({ title: 'Neon Fiber Crystal', status: 'running', frames: '7 / 24', paid: '', lost: null, label: 'running', download: null, startedAt: '2026-12-16T10:42:30Z' });
    expect(rows[1]).toMatchObject({ title: 'Custom .blend', status: null, label: 'forgotten', forgotten: true, frames: '', bars: [] });
    expect(rows[2]!.label).toBe('unknown');
    expect(rows[3]!.label).toBe('loading');
  });
  it('stand unavailable: rows without statuses', () => {
    expect(buildRows([entry('a')], {}, true)[0]).toMatchObject({ status: null, label: null });
  });
});

const done = (id: string, extra: Partial<JobInfo>): StatusResult => ({
  kind: 'ok',
  info: { ...info, job_id: id, status: 'done', frames: 3, verified: 2, price: 15_000_000, ...extra } as JobInfo,
});
const v = (k: number, worker: 'w1' | 'w2' | 'w3', verdict: 'PASS' | 'SSIM_FAIL') => ({ k, worker, verdict });

describe('Paid / Lost / Receipt / Download', () => {
  const st: Record<string, StatusResult> = {
    a: done('a', { verdicts: [v(0, 'w1', 'PASS'), v(1, 'w2', 'SSIM_FAIL'), v(2, 'w1', 'PASS')], anchor: { tx_hash: '0xab', status: 'committed' } }),
    b: done('b', { verdicts: [v(0, 'w1', 'PASS')] }),
    c: done('c', { status: 'paused', frames: 24, verdicts: [] }),
  };
  const rows = buildRows([entry('a'), entry('b'), entry('c')], st);
  it('Paid = verified frames × price, Lost = failures × price and the worker', () => {
    expect(rows[0]).toMatchObject({ paid: '0.45', lost: '0.15', lostNote: 'W2 cut off', label: 'complete', tx: '0xab', canAnchor: false, download: '/api/jobs/a/output.zip' });
    expect(rows[1]).toMatchObject({ paid: '0.15', lost: null, lostNote: '', tx: null, canAnchor: true });
  });
  it('barcode: one bar per frame: verified, failed, no verdict', () => {
    expect(rows[0]!.bars).toEqual(['verified', 'failed', 'verified']);
    expect(rows[1]!.bars).toEqual(['verified', 'empty', 'empty']);
  });
  it('not finished: no receipt or ZIP, zero paid is hidden', () => {
    expect(rows[2]).toMatchObject({ label: 'paused', canAnchor: false, download: null, paid: '' });
  });
  it('totals and filters', () => {
    expect(summarize(rows)).toEqual({ paid: '0.60 CKB paid', lost: '0.15 CKB lost' });
    expect(filterCounts(rows)).toEqual({ all: 3, complete: 2, paused: 1, breaker: 1 });
    expect(rows.filter((r) => matchesFilter(r, 'breaker')).map((r) => r.id)).toEqual(['a']);
    expect(rows.filter((r) => matchesFilter(r, 'paused')).map((r) => r.id)).toEqual(['c']);
  });
});

describe('Replay recordings in the table', () => {
  const rows = buildRows([entry('a')], {}, true, { default: 'r2', outputs: { r2: ['mp4', 'zip'], r1: ['mp4'] } });
  it('labelled rows, "—" instead of numbers, ZIP only if it is in outputs', () => {
    expect(rows.map((r) => [r.recording, r.id, r.href, r.download])).toEqual([
      [false, 'a', '/studio/a', null],
      [true, 'r2', '/recording/r2', '/replay/r2/output.zip'],
      [true, 'r1', '/recording/r1', null],
    ]);
    expect(rows[1]).toMatchObject({ title: 'r2', label: 'recording', frames: '', paid: '', lost: null, startedAt: null, tx: null, bars: [] });
  });
  it('recordings are excluded from totals and filters except All', () => {
    expect(summarize(rows)).toEqual({ paid: null, lost: null });
    expect(filterCounts(rows)).toEqual({ all: 3, complete: 0, paused: 0, breaker: 0 });
  });
});

describe('loadStatuses', () => {
  it('404 is forgotten, anything else unavailable, at most 4 at once', async () => {
    let active = 0;
    let peak = 0;
    const get = async (id: string): Promise<JobInfo> => {
      active++;
      peak = Math.max(peak, active);
      for (let i = 0; i < 3; i++) await Promise.resolve();
      active--;
      if (id === 'gone') throw new HttpError('nf', 404);
      if (id === 'bad') throw new HttpError('boom', 500);
      return info;
    };
    const got: Record<string, string> = {};
    await loadStatuses(['gone', 'bad', 'a', 'b', 'c', 'd', 'e', 'f'], get, (id, s) => (got[id] = s.kind), new AbortController().signal);
    expect(got).toMatchObject({ gone: 'forgotten', bad: 'unavailable', a: 'ok', f: 'ok' });
    expect(peak).toBeLessThanOrEqual(4);
  });
});

describe('loadStatuses: abort', () => {
  it('after abort the queue sends no requests and onStatus stays silent', async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    const get = vi.fn((_id: string, signal: AbortSignal) => new Promise<JobInfo>((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted')))));
    const onStatus = vi.fn();
    const done = loadStatuses(['1', '2', '3', '4', '5', '6', '7', '8'], get, onStatus, ac.signal);
    await vi.advanceTimersByTimeAsync(1000);
    expect(get).toHaveBeenCalledTimes(4);
    ac.abort();
    await done;
    expect(get).toHaveBeenCalledTimes(4);
    expect(onStatus).not.toHaveBeenCalled();
  });
});

describe('watchStatuses', () => {
  const never = (_id: string, signal: AbortSignal) => new Promise<JobInfo>((_, rej) => signal.addEventListener('abort', () => rej(new Error('aborted'))));
  it('no network, stand unavailable or empty ids: no requests and no cleanup', () => {
    const get = vi.fn(never);
    expect(watchStatuses({ network: null, down: false, ids: ['a'] }, get, vi.fn())).toBeUndefined();
    expect(watchStatuses({ network: {}, down: true, ids: ['a'] }, get, vi.fn())).toBeUndefined();
    expect(watchStatuses({ network: {}, down: false, ids: [] }, get, vi.fn())).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
  });
  it('cleanup aborts in-flight requests and the queue', async () => {
    vi.useFakeTimers();
    const get = vi.fn(never);
    const onStatus = vi.fn();
    const stop = watchStatuses({ network: {}, down: false, ids: ['1', '2', '3', '4', '5', '6'] }, get, onStatus)!;
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(4);
    stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(get).toHaveBeenCalledTimes(4);
    expect(onStatus).not.toHaveBeenCalled();
  });
});

describe('replayRuns', () => {
  it('default first, no duplicates; no index means empty', () => {
    expect(replayRuns({ default: 'r2', outputs: { r1: [], r2: ['mp4'] } })).toEqual([{ run: 'r2', isDefault: true }, { run: 'r1', isDefault: false }]);
    expect(replayRuns(null)).toEqual([]);
    expect(replayRuns({ default: '' })).toEqual([]);
  });
});

describe('scenePreview', () => {
  it('every demo scene has a preview in public/scenes', () => {
    const missing = DEMO_SCENES.map((s) => scenePreview(s.scene_id)).filter((f) => !existsSync(new URL(`../../public${f}`, import.meta.url)));
    expect(missing).toEqual([]);
  });
});

describe('trips from history (CB), pending anchor, cancelled/failed', () => {
  const passAll = [v(0, 'w1', 'PASS'), v(1, 'w3', 'PASS'), v(2, 'w1', 'PASS')];
  it('verdicts already PASS, history remembers the trip: Lost, Paid and the Breaker trips filter', () => {
    const rows = buildRows([{ ...entry('a'), trips: 1 }, entry('b')], { a: done('a', { verdicts: passAll }), b: done('b', { verdicts: passAll }) });
    expect(rows[0]).toMatchObject({ lost: '0.15', paid: '0.60', lostNote: '' });
    expect(rows[1]).toMatchObject({ lost: null, paid: '0.45' });
    expect(rows.filter((r) => matchesFilter(r, 'breaker')).map((r) => r.id)).toEqual(['a']);
  });
  it('non-PASS verdicts and trips are not added up', () => {
    const bad = [v(0, 'w1', 'PASS'), v(1, 'w2', 'SSIM_FAIL'), v(2, 'w1', 'PASS')];
    expect(buildRows([{ ...entry('a'), trips: 1 }], { a: done('a', { verdicts: bad }) })[0]).toMatchObject({ lost: '0.15', paid: '0.45', lostNote: 'W2 cut off' });
  });
  it('anchor pending; status word from statusWord: cancelled is stopped, queued is running', () => {
    const st = { a: done('a', { anchor: { tx_hash: '0xab', status: 'pending' } }), b: done('b', { status: 'cancelled' }), c: done('c', { status: 'failed' }), d: done('d', { status: 'queued', frames: 5 }) };
    const rows = buildRows(['a', 'b', 'c', 'd'].map((id) => entry(id)), st);
    expect(rows[0]).toMatchObject({ tx: '0xab', anchorPending: true });
    expect(rows.slice(1).map((r) => [r.label, r.canAnchor])).toEqual([['stopped', false], ['failed', false], ['running', false]]);
  });
  it('trips without a status (Loading, forgotten, down): Lost is empty', () => {
    for (const [st, down] of [[{}, false], [{ a: { kind: 'forgotten' } as StatusResult }, false], [{}, true]] as const) expect(buildRows([{ ...entry('a'), trips: 2 }], st, down)[0]!.lost).toBeNull();
  });
});
