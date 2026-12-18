import { describe, expect, it } from 'vitest';
import type { CircuitBreakerEvent } from '@framemesh/protocol';
import type { Attempt, Balances } from '../state/job.ts';
import { workerRows } from './workers.ts';

const bal = (w1: number, w2: number, w3: number): Balances => ({ artist: 0, hub: 0, workers: { w1, w2, w3 } });
const view = (frames: Record<number, Attempt[]>, breakers: CircuitBreakerEvent[] = [], status = 'running' as const) => ({
  status, frames, breakers, initialBalances: bal(0, 0, 0), balances: bal(300, 100, 0),
});
const at = (worker: 'w1' | 'w2' | 'w3', p: Partial<Attempt> = {}): Attempt => ({ worker, assigned_ts: 0, ...p });

describe('workerRows', () => {
  it('always W1…W3; without events all idle, earnings are the balance gain', () => {
    const rows = workerRows(view({}));
    expect(rows.map((r) => `${r.id}:${r.state}`)).toEqual(['w1:idle', 'w2:idle', 'w3:idle']);
    expect(rows[0]!.earned).toBe(300);
    expect(workerRows({ ...view({}), balances: null })[0]!.earned).toBeNull();
  });
  it('works: an attempt without verdict or CB gives "renders frame k"; Frames counts PASS', () => {
    const rows = workerRows(view({ 0: [at('w1', { verdict: 'PASS' })], 1: [at('w1')], 2: [at('w3', { verdict: 'PASS' })] }));
    expect(rows[0]).toMatchObject({ state: 'works', text: 'renders frame 1', frames: 1 });
    expect(rows[2]).toMatchObject({ state: 'idle', frames: 1 });
  });
  it('cut: after a CB the worker is cut off with a reason in words, even with an open attempt', () => {
    const cb = { type: 'circuit_breaker', k: 1, worker: 'w2', reason: 'SSIM_FAIL', loss: 1, ts: 1 } as CircuitBreakerEvent;
    const rows = workerRows(view({ 1: [at('w2', { cb: { reason: 'SSIM_FAIL', loss: 1 } })] }, [cb]));
    expect(rows[1]).toMatchObject({ state: 'cut', text: 'cut off: garbage frame' });
  });
  it('finished job: nobody works', () => {
    expect(workerRows(view({ 0: [at('w1')] }, [], 'done' as never))[0]!.state).toBe('idle');
  });
});
