import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JobStatus } from '@framemesh/protocol';
import { availableActions, isFinished, jobMoney, jobSummary, jobTiming, jobTitle, pageState, paymentsFold, postJobAction } from './controls.ts';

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

describe('jobSummary', () => {
  const paid = (worker: string, fee?: number) => ({ worker, payment_hash: '0xaa', preimage: '0xbb', fee }) as never;
  const assigned = (worker: string) => ({ worker }) as never;

  it('кадры из джоба, воркеры без повторов, оплачено = цена × оплаты + комиссии', () => {
    const frames = { 0: [paid('w1', 750_000)], 1: [assigned('w2'), paid('w3', 750_000)], 2: [assigned('w1')] };
    expect(jobSummary(frames, 30, 15_000_000)).toEqual(['30 frames', '3 workers', '0.315 CKB paid']);
  });

  it('нет размера джоба — по наибольшему k; единственное число', () => {
    expect(jobSummary({ 0: [assigned('w1')] }, null, 15_000_000)).toEqual(['1 frame', '1 worker']);
    expect(jobSummary({ 4: [assigned('w1')] }, null, null)).toEqual(['5 frames', '1 worker']);
  });

  it('нет оплат или цены — суммы нет; пустой джоб — пусто', () => {
    expect(jobSummary({ 0: [paid('w1')] }, 2, null)).toEqual(['2 frames', '1 worker']);
    expect(jobSummary({}, null, null)).toEqual([]);
    expect(jobSummary({}, 24, 15_000_000)).toEqual(['24 frames']);
  });
});

describe('jobMoney', () => {
  const paid = { worker: 'w1' as const, assigned_ts: 0, payment_hash: '0x01' as const, preimage: '0x02' as const, fee: 5 };
  it('оплачено = цена × оплаты + комиссии; потеряно — loss попыток с отказом', () => {
    const frames = { 0: [{ worker: 'w2' as const, assigned_ts: 0, cb: { reason: 'SSIM_FAIL' as const, loss: 15 } }, paid], 1: [paid] };
    expect(jobMoney(frames, 100)).toEqual({ spent: 210, lost: 15 });
  });
  it('нет оплат или цены — оплачено null', () => {
    expect(jobMoney({}, 100)).toEqual({ spent: null, lost: 0 });
    expect(jobMoney({ 0: [paid] }, null)).toEqual({ spent: null, lost: 0 });
  });
});

describe('paymentsFold', () => {
  it('джоб идёт или стоит на паузе — лог не сворачивается: новые оплаты в конце списка остаются на виду', () => {
    expect(paymentsFold(30, 'running')).toBeNull();
    expect(paymentsFold(30, 'paused')).toBeNull();
    expect(paymentsFold(30, null)).toBeNull();
  });

  it('завершённый джоб: длинный список — первые 10; хвост до пяти строк не прячем', () => {
    expect(paymentsFold(30, 'done')).toBe(10);
    expect(paymentsFold(16, 'cancelled')).toBe(10);
    expect(paymentsFold(15, 'done')).toBeNull();
    expect(paymentsFold(0, 'failed')).toBeNull();
  });
});

describe('jobTiming', () => {
  const started = Date.UTC(2026, 11, 15, 5, 24, 2);

  it('завершённый джоб: когда запущен и сколько шёл', () => {
    expect(jobTiming({ status: 'done', started_ts: started, status_ts: started + 172_536 })).toEqual(['started 2026-12-15 05:24Z', 'took 2 min 53 s']);
    expect(jobTiming({ status: 'cancelled', started_ts: started, status_ts: started + 40_000 })).toEqual(['started 2026-12-15 05:24Z', 'took 40 s']);
  });

  it('джоб идёт или на паузе — длительности нет; запуска в событиях нет — пусто', () => {
    expect(jobTiming({ status: 'running', started_ts: started, status_ts: started })).toEqual(['started 2026-12-15 05:24Z']);
    expect(jobTiming({ status: 'paused', started_ts: started, status_ts: started + 5000 })).toEqual(['started 2026-12-15 05:24Z']);
    expect(jobTiming({ status: 'queued', started_ts: null, status_ts: started })).toEqual([]);
    expect(jobTiming({ status: 'done', started_ts: null, status_ts: started })).toEqual([]);
  });
});
