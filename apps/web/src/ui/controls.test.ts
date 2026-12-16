import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobStatus } from '@framemesh/protocol';
import { availableActions, isFinished, jobTitle, pageState, postJobAction } from './controls.ts';

describe('availableActions', () => {
  const cases: [JobStatus | null, string[]][] = [
    [null, []],
    ['queued', ['cancel']],
    ['running', ['pause', 'cancel']],
    ['paused', ['resume', 'cancel']],
    ['cancelled', []],
    ['done', []],
    ['failed', []],
  ];
  it.each(cases)('%s', (status, expected) => expect(availableActions(status)).toEqual(expected));
});

describe('postJobAction', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('POSTs to the job endpoint', async () => {
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', f);
    await postJobAction('j 1', 'pause');
    expect(f).toHaveBeenCalledWith('/api/jobs/j%201/pause', { method: 'POST', signal: expect.any(AbortSignal) });
  });
  it('throws the ApiError text, not the raw body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"error":"job not running"}', { status: 409 })));
    await expect(postJobAction('j', 'resume')).rejects.toThrow('job not running');
  });
});

describe('jobTitle', () => {
  it('names the render or the recording', () => {
    expect(jobTitle('live', 'abcdefgh-1234-5678', null)).toBe('Render abcdefgh…5678');
    expect(jobTitle('live', 'j1', null)).toBe('Render j1');
    expect(jobTitle('replay', null, 'run-1')).toBe('Recorded run run-1');
    expect(jobTitle('replay', null, null)).toBe('Recorded run');
  });
});

describe('pageState', () => {
  const base = { mode: 'live', status: null, error: null, jobNotFound: false, networkDown: false, jobId: 'j1' } as const;
  it.each([
    ['no events yet', {}, 'job'],
    ['queued keeps the page', { status: 'queued' }, 'queued'],
    ['running', { status: 'running' }, 'job'],
    ['job not found', { error: 'x', jobNotFound: true, networkDown: true }, 'error'],
    ['bad id or failed load, stand reachable', { error: 'x' }, 'error'],
    ['stand down, no events', { networkDown: true }, 'offline'],
    ['stand down with a socket error', { networkDown: true, error: 'x' }, 'offline'],
    ['stand down but events flow', { networkDown: true, status: 'running' }, 'job'],
    ['error mid-job keeps areas', { status: 'running', error: 'x' }, 'job'],
    ['bad id, stand down', { jobId: null, error: 'Invalid job id', networkDown: true }, 'error'],
    ['replay without a recording', { mode: 'replay', error: 'x', networkDown: true }, 'error'],
    ['replay loading', { mode: 'replay' }, 'job'],
  ] as const)('%s', (_n, over, expected) => expect(pageState({ ...base, ...over })).toBe(expected));
});

it('isFinished: только done, cancelled, failed', () => {
  expect((['queued', 'running', 'paused', 'done', 'cancelled', 'failed', null] as const).map(isFinished)).toEqual([false, false, false, true, true, true, false]);
});
