import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEMO_SCENES, type JobInfo } from '@framemesh/protocol';
import { HttpError } from '../api.ts';
import type { RenderEntry } from '../renders-history.ts';
import { buildRows, loadStatuses, replayRuns, scenePreview, watchStatuses, type StatusResult } from './renders.ts';

afterEach(() => vi.useRealTimers());

const entry = (id: string, scene: RenderEntry['scene'] = 'upload'): RenderEntry => ({ job_id: id, scene, created_at: '2026-12-16T10:42:30Z' });
const info = { job_id: 'a', scene: 'neon-fiber-crystal', status: 'running', frames: 24, price: 15_000_000, verified: 7, verdicts: [] } as JobInfo;

describe('buildRows', () => {
  it('ok / forgotten / unavailable / loading', () => {
    const st: Record<string, StatusResult> = { a: { kind: 'ok', info }, b: { kind: 'forgotten' }, c: { kind: 'unavailable' } };
    const rows = buildRows([entry('a', 'neon-fiber-crystal'), entry('b'), entry('c'), entry('d')], st);
    expect(rows[0]).toMatchObject({ title: 'Neon Fiber Crystal', status: 'running', verified: '7 / 24', price: '0.15', started: '2026-12-16 10:42Z' });
    expect(rows[1]).toMatchObject({ title: 'Custom .blend', status: 'Forgotten by the stand', forgotten: true, verified: '—' });
    expect(rows[2]!.status).toBe('Status unavailable');
    expect(rows[3]!.status).toBe('Loading…');
  });
  it('стенд недоступен: строки без статусов', () => {
    expect(buildRows([entry('a')], {}, true)[0]!.status).toBeNull();
  });
});

describe('loadStatuses', () => {
  it('404 — forgotten, прочее — unavailable, не больше 4 разом', async () => {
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
  it('после abort очередь не шлёт запросы и onStatus молчит', async () => {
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
  it('сети нет, стенд недоступен или ids пусты — запросов нет и очистки нет', () => {
    const get = vi.fn(never);
    expect(watchStatuses({ network: null, down: false, ids: ['a'] }, get, vi.fn())).toBeUndefined();
    expect(watchStatuses({ network: {}, down: true, ids: ['a'] }, get, vi.fn())).toBeUndefined();
    expect(watchStatuses({ network: {}, down: false, ids: [] }, get, vi.fn())).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
  });
  it('очистка прерывает запросы в полёте и очередь', async () => {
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
  it('default первым, без повторов; нет индекса — пусто', () => {
    expect(replayRuns({ default: 'r2', outputs: { r1: [], r2: ['mp4'] } })).toEqual([{ run: 'r2', isDefault: true }, { run: 'r1', isDefault: false }]);
    expect(replayRuns(null)).toEqual([]);
    expect(replayRuns({ default: '' })).toEqual([]);
  });
});

describe('scenePreview', () => {
  it('у каждой демо-сцены есть превью в public/scenes', () => {
    const missing = DEMO_SCENES.map((s) => scenePreview(s.scene_id)).filter((f) => !existsSync(new URL(`../../public${f}`, import.meta.url)));
    expect(missing).toEqual([]);
  });
});
