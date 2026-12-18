import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobStatus } from '@framemesh/protocol';
import { availableActions, isFinished, jobMoney, jobTiming, jobTitle, pageState, paymentsFold, postJobAction } from './controls.ts';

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
  it('readable name: scene from history, upload, no history entry; recording', () => {
    expect(jobTitle('live', 'neon-fiber-crystal')).toBe('Neon Fiber Crystal');
    expect(jobTitle('live', 'upload')).toBe('Custom .blend');
    expect(jobTitle('live', null)).toBe('Render');
    expect(jobTitle('replay', null)).toBe('Recording');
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

it('isFinished: only done, cancelled, failed', () => {
  expect((['queued', 'running', 'paused', 'done', 'cancelled', 'failed', null] as const).map(isFinished)).toEqual([false, false, false, true, true, true, false]);
});

describe('jobMoney', () => {
  const paid = { worker: 'w1' as const, assigned_ts: 0, payment_hash: '0x01' as const, preimage: '0x02' as const, fee: 5 };
  it('paid = price × payments + fees; lost = loss of rejected attempts', () => {
    const frames = { 0: [{ worker: 'w2' as const, assigned_ts: 0, cb: { reason: 'SSIM_FAIL' as const, loss: 15 } }, paid], 1: [paid] };
    expect(jobMoney(frames, 100)).toEqual({ spent: 210, lost: 15 });
  });
  it('no payments or price gives paid null', () => {
    expect(jobMoney({}, 100)).toEqual({ spent: null, lost: 0 });
    expect(jobMoney({ 0: [paid] }, null)).toEqual({ spent: null, lost: 0 });
  });
});

describe('paymentsFold', () => {
  it('running or paused job: the log does not collapse, new payments at the end stay visible', () => {
    expect(paymentsFold(30, 'running')).toBeNull();
    expect(paymentsFold(30, 'paused')).toBeNull();
    expect(paymentsFold(30, null)).toBeNull();
  });

  it('finished job: a long list shows the first 10; a tail of up to five rows is not hidden', () => {
    expect(paymentsFold(30, 'done')).toBe(10);
    expect(paymentsFold(16, 'cancelled')).toBe(10);
    expect(paymentsFold(15, 'done')).toBeNull();
    expect(paymentsFold(0, 'failed')).toBeNull();
  });
});

describe('jobTiming', () => {
  const started = Date.UTC(2026, 11, 15, 5, 24, 2);
  const now = started + 4 * 60_000;
  const at = { label: 'Started', value: '4 min ago', title: '2026-12-15 05:24Z' };

  it('finished job: when it started (relative, exact in title) and how long it ran', () => {
    expect(jobTiming({ status: 'done', started_ts: started, status_ts: started + 172_536 }, now)).toEqual([at, { label: 'Took', value: '2 min 53 s' }]);
    expect(jobTiming({ status: 'cancelled', started_ts: started, status_ts: started + 40_000 }, now)).toEqual([at, { label: 'Took', value: '40 s' }]);
  });

  it('running or paused job has no duration; no start in events gives empty', () => {
    expect(jobTiming({ status: 'running', started_ts: started, status_ts: started }, now)).toEqual([at]);
    expect(jobTiming({ status: 'paused', started_ts: started, status_ts: started + 5000 }, now)).toEqual([at]);
    expect(jobTiming({ status: 'queued', started_ts: null, status_ts: started }, now)).toEqual([]);
    expect(jobTiming({ status: 'done', started_ts: null, status_ts: started }, now)).toEqual([]);
  });
});
