import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtures } from '@framemesh/protocol/fixtures';
import type { CoordinatorMessage, Hex, JobEvent, Verdict, WorkerId } from '@framemesh/protocol';
import { TILE_SIZE, encodePng } from '@framemesh/protocol';
import { createReferences } from './refs.ts';
import { MAX_REQUEUES, MAX_WORKER_FAULTS, createCoordinator } from './core.ts';
import type { JobSpec, Payments } from './core.ts';

const W: WorkerId[] = ['w1', 'w2', 'w3'];
const { assign: assignFx } = fixtures.coordinatorMessages;
const { frame_ready } = fixtures.workerMessages;

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const spec = (job_id: string, frames: number): JobSpec => ({
  job_id,
  scene: 'neon-fiber-crystal',
  frames,
  price: 1000,
  spp: assignFx.spp,
  res: assignFx.res,
  seed: 100,
});

interface Rig {
  /** ms for a worker to render, pay, verify; verdict per attempt */
  render?: (w: WorkerId, k: number) => number;
  pay?: () => number;
  verify?: (hash: Hex, worker: WorkerId) => { ms: number; verdict: Verdict } | 'throw';
  checkOk?: (w: WorkerId) => boolean;
  /** ms the invoice check takes */
  checkMs?: () => number;
  /** n = 1-based pay call for this payment hash */
  payOk?: (hash: Hex, n: number) => boolean;
  /** references.prepare of frame k, nth call for it (1-based) */
  prepare?: (k: number, n: number) => Promise<void>;
  /** the worker answers this assign (n = 1-based assign count of the worker, over all jobs) with frame_error instead of rendering */
  fault?: (w: WorkerId, n: number, job: string) => boolean;
}

function rig(r: Rig = {}) {
  let n = 0;
  const sent: { w: WorkerId; msg: CoordinatorMessage }[] = [];
  const online = new Set<WorkerId>();
  const wait = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
  const assigns = new Map<WorkerId, number>();
  const renders = new Map<WorkerId, ReturnType<typeof setTimeout>>();
  const calls = { check: 0, pay: new Map<Hex, number>(), prepare: new Map<number, number>() };
  const logs: string[] = [];
  const payments: Payments = {
    check: async (d) => {
      calls.check++;
      await wait(r.checkMs?.() ?? 0);
      return r.checkOk?.(d.worker) === false ? { ok: false } : { ok: true, payment_hash: `0x${(++n).toString(16).padStart(64, '0')}` };
    },
    pay: async (a) => {
      const nth = (calls.pay.get(a.payment_hash) ?? 0) + 1;
      calls.pay.set(a.payment_hash, nth);
      await wait(r.pay?.() ?? 10);
      if (r.payOk?.(a.payment_hash, nth) === false) return { ok: false };
      return { ok: true, preimage: fixtures.events.frame_paid.preimage, fee: 5, payment_ms: 10 };
    },
    verify: async (a) => {
      const v = r.verify?.(a.payment_hash, a.worker) ?? { ms: 10, verdict: 'PASS' as Verdict };
      if (v === 'throw') throw new Error('bad reference');
      await wait(v.ms);
      return { verdict: v.verdict, ssim: 0.9, tile_score: 0.9, laplace_ratio: 0.9, verify_ms: v.ms };
    },
  };
  const c = createCoordinator({
    clock: { now: () => Date.now() },
    workers: {
      send(w, msg) {
        sent.push({ w, msg });
        if (msg.type === 'cancel') return clearTimeout(renders.get(w)); // the real worker aborts its render on cancel
        if (msg.type !== 'assign') return;
        // fake worker: renders, then announces frame_ready if still online
        const nth = (assigns.get(w) ?? 0) + 1;
        assigns.set(w, nth);
        if (r.fault?.(w, nth, msg.job_id)) {
          setTimeout(() => c.onWorkerMessage(w, { type: 'frame_error', job_id: msg.job_id, k: msg.k, error: 'boom' }), 5);
          return;
        }
        clearTimeout(renders.get(w));
        renders.set(w, setTimeout(() => {
          if (online.has(w)) {
            c.onWorkerMessage(w, { ...frame_ready, job_id: msg.job_id, k: msg.k });
          }
        }, r.render?.(w, msg.k) ?? 20));
      },
    },
    payments,
    references: {
      prepare: async (_job, k) => {
        const nth = (calls.prepare.get(k) ?? 0) + 1;
        calls.prepare.set(k, nth);
        await r.prepare?.(k, nth);
      },
    },
    log: (m) => void logs.push(m),
  });
  const up = (w: WorkerId) => (online.add(w), c.workerConnected(w));
  const down = (w: WorkerId) => (online.delete(w), c.workerDisconnected(w));
  return { c, sent, up, down, calls, logs, online };
}

const settle = () => vi.advanceTimersByTimeAsync(100_000);
const types = (evs: JobEvent[]) => evs.map((e) => e.type);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_765_000_000_000);
});
afterEach(() => vi.useRealTimers());

describe('one job on three workers', () => {
  it('reaches done with events in contract order and shape', async () => {
    const { c, up } = rig();
    c.submit(spec('j1', 7));
    W.forEach(up);
    await settle();
    const evs = c.history('j1');
    expect(c.info('j1')).toMatchObject({ status: 'done', verified: 7 });

    expect(evs[0]).toMatchObject({ type: 'job_state', status: 'running' });
    expect(evs.slice(-2).map((e) => e.type)).toEqual(['job_state', 'job_done']);
    expect(evs.at(-2)).toMatchObject({ status: 'done' });
    // ts from the injected clock, never going back
    evs.forEach((e, i) => expect(e.ts >= (evs[i - 1]?.ts ?? 0)).toBe(true));
    // every frame: assigned -> encrypted -> paid -> verified(PASS), once
    for (let k = 0; k < 7; k++) {
      const mine = evs.filter((e) => 'k' in e && e.k === k).map((e) => e.type);
      expect(mine).toEqual(['frame_assigned', 'frame_encrypted', 'frame_paid', 'frame_verified']);
    }
    // each event has exactly the fields of the contract's fixture of the same type
    for (const e of evs) {
      const fx = fixtures.events[e.type] as Record<string, unknown>;
      const want = Object.keys(fx).filter((key) => e.type !== 'job_state' || key !== 'position' && key !== 'eta_s');
      expect(Object.keys(e).sort()).toEqual(want.sort());
    }
    // payment hashes are unique per attempt
    const hashes = evs.flatMap((e) => (e.type === 'frame_encrypted' ? [e.payment_hash] : []));
    expect(new Set(hashes).size).toBe(7);
  });

  it('assign carries seed_k, spp, res, scene and price', async () => {
    const { c, up, sent } = rig();
    c.submit({ ...spec('j1', 2), price: 4321 });
    up('w1');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent[0]).toEqual({
      w: 'w1',
      msg: { type: 'assign', job_id: 'j1', k: 0, seed_k: 100, spp: assignFx.spp, res: assignFx.res, scene: 'neon-fiber-crystal', price: 4321 },
    });
  });
});

describe('queue', () => {
  it('second job waits with position and eta, starts after the first', async () => {
    const { c, up } = rig();
    const a = c.submit(spec('a', 3));
    const b = c.submit(spec('b', 3));
    const d = c.submit(spec('d', 3));
    W.forEach(up);
    expect(a.status).toBe('running');
    expect(b).toMatchObject({ status: 'queued', position: 1 });
    expect(d).toMatchObject({ status: 'queued', position: 2 });
    expect(b.eta_s).toBeGreaterThan(0);
    expect(d.eta_s!).toBeGreaterThan(b.eta_s!);
    expect(c.info('b')).toMatchObject({ status: 'queued', position: 1 });
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect(c.info('b')?.status).toBe('done');
    expect(c.history('d').filter((e) => e.type === 'job_state').map((e) => (e as { position?: number }).position)).toEqual([2, 1, undefined, undefined]);
  });

  it('cancel of a queued job removes it and moves the others up', () => {
    const { c } = rig();
    c.submit(spec('a', 3));
    c.submit(spec('b', 3));
    c.submit(spec('d', 3));
    expect(c.cancel('b')).toEqual({ ok: true, value: { job_id: 'b', status: 'cancelled' } });
    expect(c.info('d')).toMatchObject({ position: 1 });
    expect(c.history('d').at(-1)).toMatchObject({ status: 'queued', position: 1 });
  });
});

describe('hasActiveJob', () => {
  it('is true until every job is in a final status', () => {
    const { c } = rig();
    expect(c.hasActiveJob()).toBe(false);
    c.submit(spec('a', 3));
    expect(c.hasActiveJob()).toBe(true);
    c.cancel('a');
    expect(c.hasActiveJob()).toBe(false);
  });

  it('is true for a paused job, and for a cancelled job until its frames in payment are verified', async () => {
    const { c, up } = rig();
    c.submit(spec('a', 9));
    c.pause('a');
    expect(c.hasActiveJob()).toBe(true);
    c.resume('a');
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(25); // three frames in payment
    c.cancel('a');
    expect(c.settling('a')).toBe(true);
    expect(c.hasActiveJob()).toBe(true);
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'cancelled', verified: 3 });
    expect(c.hasActiveJob()).toBe(false);
  });
});

describe('pause, resume, cancel', () => {
  it('pause stops new frames, in-flight frames finish, resume continues', async () => {
    const { c, up } = rig();
    c.submit(spec('j', 9));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(25); // three frames rendered, paying
    expect(c.pause('j')).toMatchObject({ ok: true, value: { status: 'paused' } });
    await settle();
    let evs = c.history('j');
    expect(evs.filter((e) => e.type === 'frame_assigned')).toHaveLength(3);
    expect(evs.filter((e) => e.type === 'frame_verified')).toHaveLength(3);
    expect(c.info('j')?.status).toBe('paused');
    expect(c.pause('j')).toEqual({ ok: false, error: 'bad_state' });
    c.resume('j');
    await settle();
    evs = c.history('j');
    expect(c.info('j')).toMatchObject({ status: 'done', verified: 9 });
    expect(evs.filter((e) => e.type === 'job_state').map((e) => (e as { status: string }).status)).toEqual(['running', 'paused', 'running', 'done']);
  });

  it('a frame announced during pause is paid only after resume', async () => {
    const { c, up } = rig();
    c.submit(spec('j', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(5); // assigned, rendering
    c.pause('j');
    await settle();
    expect(types(c.history('j'))).toContain('frame_encrypted');
    expect(types(c.history('j'))).not.toContain('frame_paid');
    c.resume('j');
    await settle();
    expect(c.info('j')?.status).toBe('done');
  });

  it('cancel sends cancel to the workers, ends the job, frees the lock', async () => {
    const { c, up, sent } = rig();
    c.submit(spec('a', 9));
    c.submit(spec('b', 1));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(5); // all three still rendering
    expect(c.cancel('a')).toEqual({ ok: true, value: { job_id: 'a', status: 'cancelled' } });
    expect(sent.filter((s) => s.msg.type === 'cancel').map((s) => s.w).sort()).toEqual(W);
    expect(sent.filter((s) => s.msg.type === 'cancel').every((s) => s.msg.type === 'cancel' && s.msg.job_id === 'a')).toBe(true);
    expect(c.history('a').at(-1)).toMatchObject({ type: 'job_state', status: 'cancelled' });
    expect(c.info('b')?.status).toBe('running');
    await settle();
    expect(c.info('b')?.status).toBe('done');
    expect(c.cancel('a')).toEqual({ ok: false, error: 'bad_state' });
    expect(c.cancel('zzz')).toEqual({ ok: false, error: 'not_found' });
  });

  it('cancel keeps frames already being paid: they finish and stay verified', async () => {
    const { c, up } = rig();
    c.submit(spec('a', 9));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(25); // frames are in payment
    c.cancel('a');
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'cancelled', verified: 3 });
    expect(c.history('a').filter((e) => e.type === 'frame_assigned')).toHaveLength(3);
  });
});

describe('history', () => {
  it('a late subscriber gets everything, then live events in order', async () => {
    const { c, up } = rig();
    c.submit(spec('j', 4));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(25);
    const got: JobEvent[] = [];
    const off = c.subscribe('j', (e) => got.push(e))!;
    const past = got.length;
    expect(got).toEqual(c.history('j'));
    await settle();
    expect(got.length).toBeGreaterThan(past);
    expect(got).toEqual(c.history('j'));
    off();
    c.publish('j', { type: 'balances', artist: 1, hub: 2, workers: { w1: 0, w2: 0, w3: 0 } });
    expect(got.at(-1)?.type).not.toBe('balances');
    expect(c.history('j').at(-1)).toMatchObject({ type: 'balances', ts: Date.now() });
    expect(c.subscribe('nope', () => {})).toBeUndefined();
  });
});

describe('workers leaving and cheating', () => {
  it('a worker that disconnects holding a frame: frame is re-queued, no ban, others finish', async () => {
    const { c, up, down } = rig();
    c.submit(spec('j', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(5);
    down('w2');
    expect(c.history('j').filter((e) => e.type === 'circuit_breaker')).toHaveLength(0);
    await settle();
    const evs = c.history('j');
    expect(c.info('j')).toMatchObject({ status: 'done', verified: 3 });
    expect(evs.filter((e) => e.type === 'frame_assigned' && e.k === 1)).toHaveLength(2); // k=1 was w2's
    up('w2'); // reconnect later: back in the pool for the next job
    c.submit(spec('j2', 3));
    await settle();
    expect(c.history('j2').some((e) => e.type === 'frame_assigned' && e.worker === 'w2')).toBe(true);
  });

  it('a failed verdict bans the worker for the rest of the job and the frame is retried elsewhere', async () => {
    const bad = new Set<Hex>();
    const { c, up } = rig({
      checkOk: () => true,
      verify: (h) => ({ ms: 10, verdict: bad.has(h) ? 'SSIM_FAIL' : 'PASS' }),
    });
    c.submit(spec('j', 6));
    up('w1');
    up('w2');
    up('w3');
    await vi.advanceTimersByTimeAsync(5);
    // mark the first attempt of w2 (frame 1) as garbage
    bad.add(`0x${(2).toString(16).padStart(64, '0')}`);
    await settle();
    const evs = c.history('j');
    const cb = evs.filter((e) => e.type === 'circuit_breaker');
    expect(cb).toHaveLength(1);
    expect(cb[0]).toMatchObject({ k: 1, worker: 'w2', reason: 'SSIM_FAIL', loss: 1005 });
    expect(evs.filter((e) => e.type === 'frame_assigned' && e.worker === 'w2')).toHaveLength(1);
    expect(c.info('j')).toMatchObject({ status: 'done', verified: 6 });
    expect(c.info('j')?.verdicts.every((v) => v.verdict === 'PASS' && v.worker !== 'w2')).toBe(true);
  });

  it('invoice check failure bans with loss 0; all workers banned fails the job', async () => {
    const { c, up } = rig({ checkOk: () => false });
    c.submit(spec('j', 3));
    W.forEach(up);
    await settle();
    const cb = c.history('j').filter((e) => e.type === 'circuit_breaker');
    expect(cb.map((e) => e.type === 'circuit_breaker' && [e.reason, e.loss])).toEqual(W.map(() => ['INVOICE_FAIL', 0]));
    expect(c.info('j')?.status).toBe('failed');
  });
});

const ev = (c: ReturnType<typeof rig>['c'], id: string, type: JobEvent['type']) => c.history(id).filter((e) => e.type === type);
const assignsOf = (sent: ReturnType<typeof rig>['sent'], job: string) =>
  sent.filter((s) => s.msg.type === 'assign' && s.msg.job_id === job);

describe('race paths', () => {
  it('cancel during payment or verification keeps the worker busy: next job gets no assign for it', async () => {
    const { c, up, sent } = rig();
    c.submit(spec('a', 3));
    c.submit(spec('b', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(25); // render 20, pay 20..30
    c.cancel('a');
    await vi.advanceTimersByTimeAsync(5); // 30: pay done, verify running (state paid)
    expect(assignsOf(sent, 'b')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5); // 35: still verifying
    expect(assignsOf(sent, 'b')).toHaveLength(0);
    await settle();
    expect(assignsOf(sent, 'b').length).toBeGreaterThan(0);
    expect(c.info('a')).toMatchObject({ status: 'cancelled', verified: 3 });
    expect(c.info('b')?.status).toBe('done');
  });

  it('cancel during the invoice check: nothing is encrypted or paid afterwards', async () => {
    const { c, up, calls } = rig({ checkMs: () => 30 });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(30); // frame_ready arrived at 20, checks run until 50
    c.cancel('a');
    await settle();
    expect(ev(c, 'a', 'frame_encrypted')).toHaveLength(0);
    expect(calls.pay.size).toBe(0);
  });

  it('disconnect during the invoice check: the stale answer is dropped, frame goes to another worker', async () => {
    const { c, up, down } = rig({ checkMs: () => 30 });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(30);
    down('w2');
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 3 });
    expect(ev(c, 'a', 'frame_encrypted').filter((e) => e.type === 'frame_encrypted' && e.worker === 'w2')).toHaveLength(0);
    expect(c.history('a').filter((e) => e.type === 'frame_encrypted' && e.k === 1)).toHaveLength(1);
  });

  it('duplicate frame_ready during the check is ignored', async () => {
    const { c, up, calls } = rig({ checkMs: () => 30 });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(25);
    for (const w of W) c.onWorkerMessage(w, { ...frame_ready, job_id: 'a', k: W.indexOf(w) });
    await settle();
    expect(calls.check).toBe(3);
    expect(ev(c, 'a', 'frame_encrypted')).toHaveLength(3);
  });

  it('a subscriber resuming synchronously on frame_encrypted does not pay twice', async () => {
    const { c, up, calls } = rig();
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(5); // assigned, rendering
    c.pause('a');
    c.subscribe('a', (e) => {
      if (e.type === 'frame_encrypted') c.resume('a');
    });
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect([...calls.pay.values()]).toEqual([1, 1, 1]);
  });

  it('verify throwing is our bug: frame re-queued, no ban, no verdict event', async () => {
    let first = true;
    const { c, up, logs } = rig({ verify: () => (first ? ((first = false), 'throw') : { ms: 10, verdict: 'PASS' }) });
    c.submit(spec('a', 3));
    W.forEach(up);
    await settle();
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 3 });
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(4);
    expect(logs.some((l) => l.includes('verify failed'))).toBe(true);
  });

  it('HASH_MISMATCH is reported, logged, re-queued, never a ban', async () => {
    let first = true;
    const { c, up, logs } = rig({ verify: () => ({ ms: 10, verdict: first ? ((first = false), 'HASH_MISMATCH') : 'PASS' }) });
    c.submit(spec('a', 3));
    W.forEach(up);
    await settle();
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
    expect(ev(c, 'a', 'frame_verified').filter((e) => e.type === 'frame_verified' && e.verdict === 'HASH_MISMATCH')).toHaveLength(1);
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 3 });
    expect(logs.some((l) => l.includes('hash_mismatch'))).toBe(true);
  });

  it('one failed payment is retried once and succeeds', async () => {
    const { c, up, calls, logs } = rig({ payOk: (_h, n) => n > 1 });
    c.submit(spec('a', 3));
    W.forEach(up);
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect([...calls.pay.values()]).toEqual([2, 2, 2]);
    expect(logs.filter((l) => l.includes('payment attempt 1 failed'))).toHaveLength(3);
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
  });

  it('two failed payments: frame back to the queue, no ban, next attempt has a new hash', async () => {
    const bad = new Set<Hex>();
    const { c, up, calls } = rig({ payOk: (h) => !bad.has(h) });
    c.submit(spec('a', 3));
    bad.add(`0x${(1).toString(16).padStart(64, '0')}`);
    W.forEach(up);
    await settle();
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 3 });
    expect(calls.pay.get(`0x${(1).toString(16).padStart(64, '0')}`)).toBe(2);
    expect(ev(c, 'a', 'frame_encrypted')).toHaveLength(4);
  });

  it('a payment retry waits for resume on a paused job and is never started for a cancelled one', async () => {
    const { c, up, calls } = rig({ payOk: (_h, n) => n > 1, pay: () => 10 });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(25); // first attempts in flight
    c.pause('a');
    await vi.advanceTimersByTimeAsync(50);
    expect([...calls.pay.values()]).toEqual([1, 1, 1]); // failed, retry waits
    c.resume('a');
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect([...calls.pay.values()]).toEqual([2, 2, 2]);

    const r2 = rig({ payOk: () => false });
    r2.c.submit(spec('x', 3));
    W.forEach(r2.up);
    await vi.advanceTimersByTimeAsync(25);
    r2.c.cancel('x');
    await settle();
    expect([...r2.calls.pay.values()]).toEqual([1, 1, 1]);
  });

  it('frame_error: frame re-queued, the failing worker is not banned and works on later frames', async () => {
    let w1Calls = 0;
    const { c, up } = rig({ render: (w) => (w === 'w1' && ++w1Calls === 1 ? 1e9 : 20) });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(30);
    c.onWorkerMessage('w1', { ...fixtures.workerMessages.frame_error, job_id: 'a', k: 0 });
    await settle();
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 3 });
    const f0 = ev(c, 'a', 'frame_assigned').filter((e) => e.type === 'frame_assigned' && e.k === 0).map((e) => e.type === 'frame_assigned' && e.worker);
    expect(f0).toHaveLength(2);
    c.submit(spec('b', 3));
    await settle();
    expect(ev(c, 'b', 'frame_assigned').some((e) => e.type === 'frame_assigned' && e.worker === 'w1')).toBe(true);
  });

  it('assign goes out with the slot; payment waits for the references; a failed preparation re-queues the frame when the worker answered', async () => {
    let release0!: () => void;
    const { c, up, sent, calls } = rig({
      prepare: (k, n) => (k === 0 && n === 1 ? new Promise<void>((res) => (release0 = res)) : Promise.resolve()),
    });
    c.submit(spec('a', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(100);
    // the worker renders while the references are prepared: assign is out, the frame is encrypted, nothing is paid yet
    expect(assignsOf(sent, 'a')).toHaveLength(1);
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(1);
    expect(ev(c, 'a', 'frame_encrypted')).toHaveLength(1);
    expect(ev(c, 'a', 'frame_paid')).toHaveLength(0);
    expect(calls.pay.size).toBe(0);
    release0();
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(1);
    expect(calls.pay.size).toBe(1);

    const bad = rig({ prepare: (_k, n) => (n === 1 ? Promise.reject(new Error('no ref')) : Promise.resolve()) });
    bad.c.submit(spec('b', 1));
    bad.up('w1');
    await settle();
    expect(assignsOf(bad.sent, 'b')).toHaveLength(2);
    expect(bad.sent.filter((s) => s.msg.type === 'cancel')).toHaveLength(0); // the render was not cancelled, its answer freed the frame
    expect(bad.c.info('b')?.status).toBe('done');
    // the failed preparation announced the frame once, the re-queue announced it again (as after any re-queue)
    expect(ev(bad.c, 'b', 'frame_assigned')).toHaveLength(2);
    expect(bad.logs.some((l) => l.includes('prepare_failed'))).toBe(true);
  });

  it('a frame re-queued MAX_REQUEUES times fails the job, with the reason logged', async () => {
    const { c, up, sent, logs } = rig({ prepare: () => Promise.reject(new Error('no ref')) });
    c.submit(spec('a', 2));
    W.forEach(up);
    await settle();
    expect(c.info('a')?.status).toBe('failed');
    expect(sent.filter((s) => s.msg.type === 'assign').length).toBeGreaterThan(0);
    expect(logs.some((l) => l.includes('failed') && l.includes('prepare_failed'))).toBe(true);
    expect(MAX_REQUEUES).toBe(3);
  });

  it('submit rejects a frame count that is not an integer >= 1', () => {
    const { c } = rig();
    for (const frames of [0, -1, 1.5, NaN]) expect(() => c.submit(spec('z', frames))).toThrow();
  });
});

describe('preparation, failure cap, stop on fail', () => {
  const wait = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
  const fe = fixtures.workerMessages.frame_error;

  it('a job failed by the cap: workers get cancel, the lock is released, and a worker whose payment then fails is freed', async () => {
    const { c, up, sent } = rig({
      pay: () => 10,
      payOk: () => false,
      render: (w) => (w === 'w1' ? 1 : 20),
      // frame 0 of job a: preparation fails 3 times (the first one late, while w2 is already paying frame 1)
      prepare: async (k, n) => {
        if (k !== 0 || n > 3) return;
        if (n === 1) await wait(25);
        throw new Error('no ref');
      },
    });
    c.submit(spec('a', 2));
    c.submit(spec('b', 2));
    up('w1');
    up('w2');
    await vi.advanceTimersByTimeAsync(28); // w1 answers each attempt after 1 ms: re-queues at 25, 26, 27
    expect(c.info('a')?.status).toBe('failed');
    expect(c.info('b')?.status).toBe('running');
    // w1 had answered every attempt and holds nothing; w2 is paying frame 1 when the job fails
    expect(sent.filter((s) => s.msg.type === 'cancel' && s.msg.job_id === 'a').map((s) => s.w)).toEqual(['w2']);
    await vi.advanceTimersByTimeAsync(10); // w2's payment (20..30) failed once, job a is failed
    expect(assignsOf(sent, 'b').map((s) => s.w)).toContain('w2');
  });

  it('frame_ready before the references are ready: the check waits, then verification and payment keep their order', async () => {
    let ready!: () => void;
    const { c, up, calls } = rig({ prepare: () => new Promise<void>((r) => (ready = r)) });
    c.submit(spec('a', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ev(c, 'a', 'frame_encrypted')).toHaveLength(1);
    expect(calls.pay.size).toBe(0); // 1 s after the frame was encrypted: still nothing paid
    expect(c.info('a')?.status).toBe('running');
    ready();
    await settle();
    expect(c.history('a').filter((e) => e.type.startsWith('frame_')).map((e) => e.type)).toEqual([
      'frame_assigned',
      'frame_encrypted',
      'frame_paid',
      'frame_verified',
    ]);
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 1 });
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
  });

  it('a failed preparation after the frame was encrypted drops that attempt unpaid; the retry is paid once; the worker is not blamed', async () => {
    let fail!: (e: Error) => void;
    const { c, up, sent, calls, logs } = rig({
      prepare: (_k, n) => (n === 1 ? new Promise<void>((_, rej) => (fail = rej)) : Promise.resolve()),
    });
    c.submit(spec('a', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(100);
    const first = c.latestAttempt('a', 0)!;
    expect(first.paid).toBe(false);
    fail(new Error('no ref'));
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 1 });
    expect(calls.pay.has(first.payment_hash)).toBe(false); // the invoice of the dropped attempt is never paid
    expect(calls.pay.size).toBe(1);
    expect(ev(c, 'a', 'frame_paid')).toHaveLength(1);
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
    expect(logs.filter((l) => l.includes('fault') || l.includes('excluded') || l.includes(' by w1'))).toHaveLength(0);
    expect(c.attempt('a', first.payment_hash)).toMatchObject({ paid: false });
    expect(sent.filter((s) => s.msg.type === 'cancel')).toHaveLength(0); // the worker had answered: nothing to stop
  });

  it('a failed preparation while the worker renders: the frame waits for its answer, which is never checked or paid; no fault', async () => {
    let fail!: (e: Error) => void;
    const { c, up, sent, calls, logs } = rig({
      render: () => 1e9, // answers are sent by hand below
      prepare: (_k, n) => (n === 1 ? new Promise<void>((_, rej) => (fail = rej)) : Promise.resolve()),
    });
    c.submit(spec('a', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(5);
    fail(new Error('no ref'));
    await vi.advanceTimersByTimeAsync(5);
    // not cancelled, not re-issued: frame messages carry no attempt id, so w1's next answer for frame 0 is this attempt's
    expect(sent.map((s) => s.msg.type)).toEqual(['assign']);
    expect(c.hasActiveJob()).toBe(true);
    c.onWorkerMessage('w1', { ...frame_ready, job_id: 'a', k: 0 }); // the dropped attempt's answer
    await vi.advanceTimersByTimeAsync(5);
    expect(calls.check).toBe(0);
    expect(ev(c, 'a', 'frame_encrypted')).toHaveLength(0);
    expect(assignsOf(sent, 'a')).toHaveLength(2); // re-issued only now
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(2);
    c.onWorkerMessage('w1', { ...frame_ready, job_id: 'a', k: 0 }); // the new attempt's answer
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 1 });
    expect(calls.check).toBe(1);
    expect(calls.pay.size).toBe(1);
    expect(logs.some((l) => l.includes('re-queued: prepare_failed') && l.includes(`1/${MAX_REQUEUES}`))).toBe(true);
    expect(logs.filter((l) => l.includes(' by w1') || l.includes('excluded'))).toHaveLength(0);
  });

  it('a failed preparation while the worker renders: frame_error or a disconnect then is a re-queue, not a fault', async () => {
    const fails: ((e: Error) => void)[] = [];
    const { c, up, down, logs } = rig({
      render: () => 1e9,
      prepare: (_k, n) => (n === 1 ? new Promise<void>((_, rej) => fails.push(rej)) : Promise.resolve()),
    });
    c.submit(spec('a', 2));
    up('w1');
    up('w2');
    await vi.advanceTimersByTimeAsync(5);
    fails.forEach((f) => f(new Error('no ref')));
    await vi.advanceTimersByTimeAsync(5);
    c.onWorkerMessage('w1', { ...fe, job_id: 'a', k: 0 });
    down('w2');
    up('w2');
    await vi.advanceTimersByTimeAsync(5);
    expect(logs.filter((l) => l.includes('re-queued: prepare_failed (1/'))).toHaveLength(2);
    expect(logs.filter((l) => l.includes(' by w'))).toHaveLength(0);
    // no `avoid` mark: each frame goes straight back to its worker
    expect(assignedTo(c, 'a', 0)).toEqual(['w1', 'w1']);
    expect(assignedTo(c, 'a', 1)).toEqual(['w2', 'w2']);
  });

  it('pause while the references are prepared: no new frames, a ready frame waits for resume, then it is paid once', async () => {
    let ready!: () => void;
    const { c, up, calls } = rig({ prepare: (k, n) => (k === 0 && n === 1 ? new Promise<void>((r) => (ready = r)) : Promise.resolve()) });
    c.submit(spec('a', 2));
    up('w1');
    await vi.advanceTimersByTimeAsync(100); // f0 rendered and encrypted, references pending
    c.pause('a');
    ready();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls.pay.size).toBe(0);
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(1); // nothing new is assigned during the pause
    c.resume('a');
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 2 });
    expect(ev(c, 'a', 'frame_paid').filter((e) => e.type === 'frame_paid' && e.k === 0)).toHaveLength(1);
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(2); // f0 once, f1 after resume
  });

  it('resume while the references are still pending does not pay twice', async () => {
    let ready!: () => void;
    const { c, up, calls } = rig({ prepare: () => new Promise<void>((r) => (ready = r)) });
    c.submit(spec('a', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(100);
    c.pause('a');
    c.resume('a'); // a second settle waits next to the one from frame_ready
    ready();
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect([...calls.pay.values()]).toEqual([1]);
  });

  it('cancel while the references are prepared: workers get cancel, a late preparation emits nothing and pays nothing', async () => {
    let ready!: () => void;
    const { c, up, sent, calls } = rig({ prepare: (_k, n) => (n === 1 ? new Promise<void>((r) => (ready = r)) : Promise.resolve()) });
    c.submit(spec('a', 1));
    c.submit(spec('b', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(100);
    c.cancel('a');
    const n = c.history('a').length;
    expect(sent.filter((s) => s.msg.type === 'cancel' && s.msg.job_id === 'a')).toHaveLength(1);
    ready();
    await settle();
    expect(c.history('a')).toHaveLength(n);
    expect(c.history('a').at(-1)).toMatchObject({ type: 'job_state', status: 'cancelled' });
    expect(calls.pay.size).toBe(1); // only job b's frame
    expect(c.info('b')?.status).toBe('done');
  });

  it('a failed preparation of a failed job emits nothing more', async () => {
    let fail!: (e: Error) => void;
    const { c, up } = rig({ prepare: () => new Promise<void>((_, rej) => (fail = rej)) });
    c.submit(spec('a', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(100);
    c.cancel('a');
    const n = c.history('a').length;
    fail(new Error('no ref'));
    await settle();
    expect(c.history('a')).toHaveLength(n);
  });

  it('assign is sent with the slot: three workers get it at once, a long preparation delays neither assign nor frame_encrypted', async () => {
    const { c, up, sent } = rig({ prepare: () => wait(8_000) });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(0);
    expect(assignsOf(sent, 'a').map((s) => s.w)).toEqual(['w1', 'w2', 'w3']);
    expect(c.history('a').map((e) => e.type)).toEqual(['job_state', 'frame_assigned', 'frame_assigned', 'frame_assigned']);
    await vi.advanceTimersByTimeAsync(100);
    expect(ev(c, 'a', 'frame_encrypted')).toHaveLength(3); // long before the preparation (8 s) ends
    expect(ev(c, 'a', 'frame_paid')).toHaveLength(0);
    await settle();
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(3); // no second announcement without a re-queue
    expect(c.info('a')?.status).toBe('done');
  });

  it('a preparation failure after the event is handled as prepare_failed: logged, counted per frame, announced again', async () => {
    let fail!: (e: Error) => void;
    const { c, up, sent, logs } = rig({
      prepare: (_k, n) => (n === 1 ? new Promise<void>((_, rej) => (fail = rej)) : Promise.resolve()),
    });
    c.submit(spec('a', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(0);
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(1);
    fail(new Error('no ref'));
    await settle();
    expect(logs.some((l) => l.includes('prepare_failed') && l.includes(`1/${MAX_REQUEUES}`))).toBe(true);
    expect(ev(c, 'a', 'frame_assigned')).toHaveLength(2);
    expect(assignsOf(sent, 'a')).toHaveLength(2);
    expect(c.info('a')?.status).toBe('done');
  });

  it('disconnect while the references are prepared: a fault like during rendering; the stale preparation sends nothing', async () => {
    const { c, up, down, sent, logs } = rig({ prepare: (_k, n) => (n === 1 ? wait(50) : Promise.resolve()) });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(10);
    down('w2');
    await vi.advanceTimersByTimeAsync(100);
    expect(logs.some((l) => l.includes('re-queued: disconnect by w2'))).toBe(true);
    expect(sent.filter((s) => s.w === 'w2' && s.msg.type === 'assign')).toHaveLength(1);
    expect(assignedTo(c, 'a', 1)).toEqual(['w2', expect.stringMatching(/^w[13]$/)]);
    up('w2');
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 3 });
  });

  it('the cap: MAX_REQUEUES - 1 non-worker re-queues of one frame keep the job running, the next one fails it', async () => {
    let fails = 0;
    let gate!: () => void;
    const { c, up } = rig({ prepare: () => (++fails <= MAX_REQUEUES - 1 ? Promise.reject(new Error('no ref')) : new Promise<void>((r) => (gate = r))) });
    c.submit(spec('a', 1));
    up('w1');
    await vi.advanceTimersByTimeAsync(50); // each failed attempt is re-queued when w1 answers it (20 ms)
    expect(fails).toBe(MAX_REQUEUES);
    expect(c.info('a')?.status).toBe('running'); // the third preparation is pending
    gate();
    await settle();
    expect(c.info('a')?.status).toBe('done');
    const r2 = rig({ prepare: () => Promise.reject(new Error('no ref')) });
    r2.c.submit(spec('b', 1));
    r2.up('w1');
    await settle();
    expect(r2.c.info('b')?.status).toBe('failed');
  });

  it('the cap counts per frame: two frames with 2 non-worker re-queues each do not fail the job', async () => {
    const { c, up } = rig({ prepare: (_k, n) => (n <= 2 ? Promise.reject(new Error('no ref')) : Promise.resolve()) });
    c.submit(spec('a', 2));
    up('w1');
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 2 });
  });

  it('a ban does not count toward the cap', async () => {
    const seen = new Map<number, number>();
    const bad = new Set<Hex>([1, 2].map((i) => `0x${i.toString(16).padStart(64, '0')}` as Hex));
    const { c, up, sent } = rig({
      render: (_w, k) => (seen.set(k, (seen.get(k) ?? 0) + 1), seen.get(k)! <= 2 ? 1e9 : 20),
      verify: (h) => ({ ms: 10, verdict: bad.has(h) ? 'SSIM_FAIL' : 'PASS' }),
    });
    c.submit(spec('a', 1));
    W.forEach(up);
    for (let i = 0; i < 2; i++) {
      await vi.advanceTimersByTimeAsync(1);
      const last = sent.filter((s) => s.msg.type === 'assign').at(-1)!.w;
      c.onWorkerMessage(last, { ...fe, job_id: 'a', k: 0 });
    }
    await settle();
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(2);
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 1 });
  });
});

describe('attempt lookup', () => {
  it('by payment hash and by frame index, paid flag and verdict', async () => {
    const bad = new Set<Hex>([`0x${(2).toString(16).padStart(64, '0')}`]);
    const { c, up } = rig({ verify: (h) => ({ ms: 10, verdict: bad.has(h) ? 'SSIM_FAIL' : 'PASS' }) });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(5);
    expect(c.latestAttempt('a', 1)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(21); // 26: check done, encrypted, pay in flight
    expect(c.latestAttempt('a', 1)).toMatchObject({ k: 1, worker: 'w2', paid: false });
    await settle();
    const failed = c.attempt('a', `0x${(2).toString(16).padStart(64, '0')}`);
    expect(failed).toEqual({ payment_hash: `0x${(2).toString(16).padStart(64, '0')}`, k: 1, worker: 'w2', paid: true, verdict: 'SSIM_FAIL' });
    expect(c.latestAttempt('a', 1)).toMatchObject({ paid: true, verdict: 'PASS' });
    expect(c.latestAttempt('a', 1)?.worker).not.toBe('w2');
    expect(c.attempt('a', '0xdead')).toBeUndefined();
    expect(c.attempt('nope', '0xdead')).toBeUndefined();
  });
});

describe('invariant: no worker holds two paid-unverified frames', () => {
  it.each([1, 2, 3, 42])('seed %i', async (seed) => {
    const rnd = mulberry32(seed);
    const { c, up, down } = rig({
      render: () => 1 + Math.floor(rnd() * 50),
      pay: () => 1 + Math.floor(rnd() * 50),
      verify: () => ({ ms: 1 + Math.floor(rnd() * 50), verdict: rnd() < 0.12 ? 'TILE_FAIL' : 'PASS' }),
      checkOk: () => rnd() > 0.03,
      checkMs: () => Math.floor(rnd() * 40),
    });
    for (const id of ['a', 'b']) c.submit(spec(id, 12));
    // worker holder per frame and open paid-unverified count per worker
    const holder = new Map<string, WorkerId>();
    const open: Record<WorkerId, number> = { w1: 0, w2: 0, w3: 0 };
    let assignedWhileOpen = 0;
    for (const id of ['a', 'b']) {
      c.subscribe(id, (e) => {
        if ('k' in e && e.type !== 'circuit_breaker') {
          if (e.type === 'frame_assigned') {
            holder.set(`${id}:${e.k}`, e.worker);
            if (open[e.worker] > 0) assignedWhileOpen++;
          }
          const w = holder.get(`${id}:${e.k}`)!;
          if (e.type === 'frame_paid') expect(++open[w]).toBeLessThanOrEqual(1);
          if (e.type === 'frame_verified') open[w]--;
        }
      });
    }
    W.forEach(up);
    // random disconnects and reconnects
    for (let t = 0; t < 40; t++) {
      await vi.advanceTimersByTimeAsync(10 + Math.floor(rnd() * 40));
      const w = W[Math.floor(rnd() * 3)]!;
      if (rnd() < 0.5) down(w);
      else up(w);
      const id = rnd() < 0.5 ? 'a' : 'b';
      const op = rnd();
      if (op < 0.2) c.pause(id);
      else if (op < 0.5) c.resume(id);
      else if (op < 0.55) c.cancel(id);
    }
    W.forEach(up);
    c.resume('a');
    c.resume('b');
    await settle();
    expect(assignedWhileOpen).toBe(0);
    expect(Object.values(open)).toEqual([0, 0, 0]);
    for (const id of ['a', 'b']) expect(['done', 'failed', 'cancelled']).toContain(c.info(id)?.status);
  });
});

describe('a payment that stays in flight (the node has not settled it yet)', () => {
  const MIN = 60_000;
  const wait = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
  const assignsOf = (sent: { w: WorkerId; msg: CoordinatorMessage }[]) =>
    sent.filter((s) => s.msg.type === 'assign').map((s) => `${s.w}:${(s.msg as { job_id: string; k: number }).job_id}:${(s.msg as { k: number }).k}`);

  it('keeps worker and frame through pause, resume, disconnect and cancel; the outcome is handled when it ends', async () => {
    const { c, up, down, sent, calls } = rig({ pay: () => 30 * MIN });
    c.submit(spec('a', 3));
    c.submit(spec('b', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(100);
    expect(assignsOf(sent)).toHaveLength(3);
    c.pause('a');
    await vi.advanceTimersByTimeAsync(5 * MIN);
    down('w1'); // a disconnect must not free a slot whose payment is in flight
    await vi.advanceTimersByTimeAsync(5 * MIN);
    up('w1');
    c.resume('a');
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(assignsOf(sent)).toHaveLength(3);
    expect([...calls.pay.values()]).toEqual([1, 1, 1]);
    expect(ev(c, 'a', 'frame_paid')).toHaveLength(0);
    c.cancel('a');
    await vi.advanceTimersByTimeAsync(MIN);
    expect(assignsOf(sent)).toHaveLength(3); // the workers are still held: job b gets nothing yet
    expect(ev(c, 'a', 'frame_paid')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(40 * MIN);
    expect(ev(c, 'a', 'frame_paid')).toHaveLength(3);
    expect(ev(c, 'a', 'frame_verified')).toHaveLength(3);
    expect(c.info('a')?.status).toBe('cancelled');
    expect(assignsOf(sent).some((s) => s.includes(':b:'))).toBe(true); // released at the verdict
  });

  it('a job failing on the re-queue cap does not free a worker whose payment is in flight', async () => {
    const { c, up, sent } = rig({ pay: () => 30 * MIN, prepare: (k, n) => (k === 1 && n <= 3 ? wait(100).then(() => Promise.reject(new Error('no ref'))) : Promise.resolve()) });
    c.submit(spec('a', 2));
    c.submit(spec('b', 2));
    up('w1');
    up('w2');
    await vi.advanceTimersByTimeAsync(100); // w1: frame 0 paying; w2: frame 1 is being prepared
    await vi.advanceTimersByTimeAsync(400);
    expect(c.info('a')?.status).toBe('failed');
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(assignsOf(sent).filter((s) => s.startsWith('w1:'))).toEqual(['w1:a:0']); // w1 is still held by its payment
    await vi.advanceTimersByTimeAsync(40 * MIN);
    expect(ev(c, 'a', 'frame_paid')).toHaveLength(1);
    expect(assignsOf(sent).filter((s) => s.startsWith('w1:')).length).toBeGreaterThan(1);
  });
});

const assignedTo = (c: ReturnType<typeof rig>['c'], job: string, k?: number) =>
  c.history(job).flatMap((e) => (e.type === 'frame_assigned' && (k === undefined || e.k === k) ? [e.worker] : []));

describe('a worker that keeps failing its own frames (rule A)', () => {
  it('one faulting worker cannot fail a job two honest workers can finish; it is excluded after 3 faults, logged once', async () => {
    const { c, up, logs } = rig({ fault: (w) => w === 'w1' });
    c.submit(spec('a', 6));
    W.forEach(up);
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 6 });
    expect(MAX_WORKER_FAULTS).toBe(3);
    expect(assignedTo(c, 'a').filter((w) => w === 'w1')).toHaveLength(3); // excluded on exactly the 3rd fault
    expect(logs.filter((l) => l.includes('excluded'))).toHaveLength(1);
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
  });

  it('a frame goes to another worker after a fault; with a single connected worker it returns to it', async () => {
    const two = rig({ fault: (w, n) => w === 'w1' && n === 1 });
    two.c.submit(spec('a', 1));
    two.up('w1');
    two.up('w2');
    await settle();
    expect(assignedTo(two.c, 'a', 0)).toEqual(['w1', 'w2']);

    const one = rig({ fault: (_w, n) => n <= 2 });
    one.c.submit(spec('a', 1));
    one.up('w1');
    await settle();
    expect(assignedTo(one.c, 'a', 0)).toEqual(['w1', 'w1', 'w1']);
    expect(one.c.info('a')?.status).toBe('done');
  });

  it('a disconnect while holding a frame counts as a fault of that worker', async () => {
    const { c, up, down, logs } = rig({ render: () => 1e9 });
    c.submit(spec('a', 6));
    W.forEach(up);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(5);
      down('w1');
      up('w1');
    }
    await vi.advanceTimersByTimeAsync(5);
    expect(logs.filter((l) => l.includes('w1 excluded'))).toHaveLength(1);
    expect(assignedTo(c, 'a').filter((w) => w === 'w1')).toHaveLength(3);
  });

  it('a job where all three workers always fault ends as failed after exactly 9 attempts', async () => {
    const { c, up, sent } = rig({ fault: () => true });
    c.submit(spec('a', 3));
    W.forEach(up);
    await settle();
    expect(c.info('a')?.status).toBe('failed');
    expect(assignsOf(sent, 'a')).toHaveLength(9);
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(0);
  });

  it('two banned and one excluded workers fail the job', async () => {
    const { c, up } = rig({ fault: (w) => w === 'w3', verify: (_h, w) => ({ ms: 10, verdict: w === 'w3' ? 'PASS' : 'SSIM_FAIL' }) });
    c.submit(spec('a', 6));
    W.forEach(up);
    await settle();
    expect(c.info('a')?.status).toBe('failed');
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(2);
  });

  it('exclusion is per job: the next job uses the worker again', async () => {
    const { c, up } = rig({ fault: (w, _n, job) => w === 'w1' && job === 'a' });
    c.submit(spec('a', 4));
    c.submit(spec('b', 6));
    W.forEach(up);
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect(c.info('b')).toMatchObject({ status: 'done', verified: 6 });
    expect(assignedTo(c, 'b')).toContain('w1');
  });

  it('worker faults do not eat the per-frame cap, which still counts faults that are not a worker\'s', async () => {
    // frame 0: w1 and w2 fault once each, then the preparation fails twice (2 < MAX_REQUEUES): still done
    const { c, up } = rig({
      fault: (w, n) => n === 1 && w !== 'w3',
      prepare: (k, n) => (k === 0 && (n === 3 || n === 4) ? Promise.reject(new Error('no ref')) : Promise.resolve()),
    });
    c.submit(spec('a', 1));
    W.forEach(up);
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 1 });
  });
});

describe('eligibility of the other worker, per-job counters, disconnects (review round)', () => {
  it('a frame only the one healthy worker may take is not left waiting for an excluded worker', async () => {
    const { c, up } = rig({ render: (w) => (w === 'w1' ? 1000 : 20), fault: (w, n) => w === 'w2' || (w === 'w1' && n === 2) });
    c.submit(spec('a', 4));
    up('w1');
    up('w2');
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 4 });
  });

  it('the fault counter is per job: 2 faults in job a and 2 in job b never exclude the worker', async () => {
    const seen: Record<string, number> = {};
    const { c, up, logs } = rig({ fault: (_w, _n, job) => (seen[job] = (seen[job] ?? 0) + 1) <= 2 });
    c.submit(spec('a', 1));
    c.submit(spec('b', 1));
    up('w1');
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect(c.info('b')?.status).toBe('done');
    expect(logs.filter((l) => l.includes('excluded'))).toHaveLength(0);
  });

  it('a frame that faulted goes straight back to its worker when the only other worker is held by an unsettled payment', async () => {
    let first = true;
    const { c, up } = rig({ pay: () => (first ? ((first = false), 30 * 60_000) : 10), fault: (w, n, job) => w === 'w2' && job === 'b' && n === 1 });
    c.submit(spec('a', 1));
    up('w1'); // w1 holds job a's payment
    await vi.advanceTimersByTimeAsync(100);
    c.cancel('a');
    c.submit(spec('b', 1));
    up('w2');
    await vi.advanceTimersByTimeAsync(100);
    expect(assignedTo(c, 'b', 0)).toEqual(['w2', 'w2']);
    expect(c.info('b')?.status).toBe('done');
  });

  it('a worker that keeps leaving during preparation of the same frame is excluded; the others finish the job', async () => {
    const { c, up, down, logs } = rig({ prepare: () => new Promise<void>((r) => setTimeout(r, 1000)) });
    c.submit(spec('a', 3));
    up('w1');
    up('w2');
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(10);
      down('w1');
      up('w1');
    }
    expect(logs.filter((l) => l.includes('w1 excluded'))).toHaveLength(1);
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 3 });
  });

  it('a frame skipped by one worker because another was idle is taken by it once the other is busy (resume pass)', async () => {
    let release0!: () => void;
    const { c, up, sent } = rig({
      render: () => 1e9,
      prepare: (k, n) => (k === 0 && n === 2 ? new Promise<void>((r) => (release0 = r)) : Promise.resolve()),
    });
    const w1k1 = () => sent.filter((s) => s.w === 'w1' && s.msg.type === 'assign' && s.msg.k === 1).length;
    c.submit(spec('a', 2));
    up('w1');
    await vi.advanceTimersByTimeAsync(5); // w1 holds f0, sent
    c.pause('a');
    c.onWorkerMessage('w1', { type: 'frame_error', job_id: 'a', k: 0, error: 'x' }); // f0 avoids w1
    up('w2');
    c.resume('a'); // w1 takes f1, w2 takes f0 (its preparation is held)
    await vi.advanceTimersByTimeAsync(5);
    expect(w1k1()).toBe(1);
    c.pause('a');
    c.onWorkerMessage('w1', { type: 'frame_error', job_id: 'a', k: 1, error: 'x' }); // f1 avoids w1 too
    release0(); // w2's preparation ends during the pause: f0 is pending again
    await vi.advanceTimersByTimeAsync(5);
    c.resume('a'); // pass 1: w1 skips (w2 idle), w2 takes f0; pass 2: w1 takes f1
    await vi.advanceTimersByTimeAsync(5);
    expect(w1k1()).toBe(2);
  });

  it('a worker that leaves while paying does not stall the others', async () => {
    let first = true;
    const { c, up, down } = rig({ pay: () => (first ? ((first = false), 1000) : 10), fault: (w, n) => w === 'w2' && n === 1 });
    c.submit(spec('a', 3));
    W.forEach(up);
    await vi.advanceTimersByTimeAsync(100);
    down('w1'); // w1 is paying frame 0
    await settle();
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 3 });
  });
});

describe('payment and breaker guarantees (rules B and C)', () => {
  it.each(['GCM_AUTH_FAIL', 'SSIM_FAIL', 'TILE_FAIL'] as const)('%s: loss is price plus the routing fee actually paid', async (verdict) => {
    const { c, up } = rig({ verify: () => ({ ms: 10, verdict }) });
    c.submit(spec('a', 3));
    W.forEach(up);
    await settle();
    const cb = ev(c, 'a', 'circuit_breaker');
    const fees = ev(c, 'a', 'frame_paid').map((e) => (e.type === 'frame_paid' ? e.fee : -1));
    expect(cb).toHaveLength(3);
    expect(fees).toEqual([5, 5, 5]);
    for (const e of cb) expect(e).toMatchObject({ reason: verdict, loss: 1000 + 5 });
  });

  it('INVOICE_FAIL: loss 0, nothing paid', async () => {
    const { c, up, calls } = rig({ checkOk: () => false });
    c.submit(spec('a', 3));
    W.forEach(up);
    await settle();
    for (const e of ev(c, 'a', 'circuit_breaker')) expect(e).toMatchObject({ reason: 'INVOICE_FAIL', loss: 0 });
    expect(ev(c, 'a', 'frame_paid')).toHaveLength(0);
    expect(calls.pay.size).toBe(0);
  });

  it('a worker with a paid, unverified frame gets no new frame until the verdict, and never holds two', async () => {
    const { c, up } = rig({ verify: () => ({ ms: 500, verdict: 'PASS' }) });
    c.submit(spec('a', 9));
    const open: Record<WorkerId, number> = { w1: 0, w2: 0, w3: 0 };
    const holder = new Map<number, WorkerId>();
    let assignedWhileOpen = 0;
    let peak = 0;
    c.subscribe('a', (e) => {
      if (e.type === 'frame_assigned') {
        holder.set(e.k, e.worker);
        if (open[e.worker] > 0) assignedWhileOpen++;
      }
      if (e.type === 'frame_paid') peak = Math.max(peak, ++open[holder.get(e.k)!]);
      if (e.type === 'frame_verified') open[holder.get(e.k)!]--;
    });
    W.forEach(up);
    await settle();
    expect(c.info('a')?.status).toBe('done');
    expect(peak).toBe(1);
    expect(assignedWhileOpen).toBe(0);
  });
});

describe('circuit breaker with the real references', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); // PNG coding is real async work
    vi.setSystemTime(1_765_000_000_000);
  });
  // drive until the job ends; the wall bound only stops a hung test
  async function drive(c: ReturnType<typeof rig>['c']) {
    for (const t0 = Date.now(); !['done', 'failed'].includes(c.info('a')?.status ?? '') && Date.now() - t0 < 60_000; ) {
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(10);
    }
  }
  const RES = { width: 384, height: 216 };
  const noise = (w: number, h: number) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([(Math.imul(i, 2654435761) >>> 24) & 255, (Math.imul(i + 7, 40503) >>> 20) & 255, 90, 255], i * 4);
    return encodePng({ width: w, height: h, data });
  };
  function seam(verdict: (w: WorkerId, k: number) => Verdict) {
    const refs = createReferences({
      renderer: { render: async (r) => (r.border ? noise(TILE_SIZE, TILE_SIZE) : noise(r.width, r.height)) },
      jobs: () => ({ scene: 'neon-fiber-crystal', spp: 12, res: RES, seed: 100 }),
    });
    let n = 0;
    const tiles = new Map<number, string[]>();
    const c = createCoordinator({
      clock: { now: () => Date.now() },
      workers: {
        send(w, msg) {
          if (msg.type === 'assign') setTimeout(() => c.onWorkerMessage(w, { ...frame_ready, job_id: msg.job_id, k: msg.k }), 20);
        },
      },
      payments: {
        check: async () => ({ ok: true, payment_hash: `0x${(++n).toString(16).padStart(64, '0')}` }),
        pay: async () => ({ ok: true, preimage: fixtures.events.frame_paid.preimage, fee: 5, payment_ms: 10 }),
        verify: async (a) => {
          const { x, y } = await refs.get(a.job_id, a.k);
          tiles.set(a.k, [...(tiles.get(a.k) ?? []), `${x},${y}`]);
          return { verdict: verdict(a.worker, a.k), ssim: 0.9, tile_score: 0.9, laplace_ratio: 0.9, verify_ms: 1 };
        },
      },
      references: refs,
    });
    const s: JobSpec = { ...spec('a', 6), res: RES };
    return { c, tiles, s, up: (w: WorkerId) => c.workerConnected(w) };
  }

  it('after a failing verdict the worker gets no frame until the job ends; the frame goes elsewhere with a new tile', async () => {
    const { c, tiles, s, up } = seam((w, k) => (w === 'w2' && k === 1 ? 'TILE_FAIL' : 'PASS'));
    c.submit(s);
    W.forEach(up);
    await drive(c);
    expect(c.info('a')).toMatchObject({ status: 'done', verified: 6 });
    expect(ev(c, 'a', 'circuit_breaker')).toMatchObject([{ k: 1, worker: 'w2', reason: 'TILE_FAIL', loss: 1005 }]);
    expect(assignedTo(c, 'a').filter((w) => w === 'w2')).toHaveLength(1);
    expect(assignedTo(c, 'a', 1)).toHaveLength(2);
    expect(assignedTo(c, 'a', 1)[1]).not.toBe('w2');
    const t = tiles.get(1)!;
    expect(t).toHaveLength(2);
    expect(t[0]).not.toBe(t[1]);
  });

  it('three bans fail the job', async () => {
    const { c, s, up } = seam(() => 'SSIM_FAIL');
    c.submit(s);
    W.forEach(up);
    await drive(c);
    expect(c.info('a')?.status).toBe('failed');
    expect(ev(c, 'a', 'circuit_breaker')).toHaveLength(3);
  });
});
