import { fixtures } from '@framemesh/protocol/fixtures';
import { describe, expect, it } from 'vitest';
import { initialJobView, jobReducer } from './job.ts';
import type { SourceEvent } from '../source/types.ts';

const ev = fixtures.events;
const run = (events: SourceEvent[]) => events.reduce(jobReducer, initialJobView);
const happy: SourceEvent[] = [ev.job_state, ev.frame_assigned, ev.frame_encrypted, ev.frame_paid, ev.frame_verified, ev.balances];

describe('jobReducer', () => {
  it('job_info кладёт состояние из JobInfo, пока событий не было; позднее job_state главнее, поздний job_info не затирает', () => {
    const info: SourceEvent = { type: 'job_info', status: 'queued', position: 2, eta_s: 40 };
    const v = run([info]);
    expect([v.status, v.position, v.eta_s]).toEqual(['queued', 2, 40]);
    expect(run([info, ev.job_state]).status).toBe('running');
    expect(run([ev.job_state, info]).status).toBe('running');
  });
  it('время: запуск — первый running, status_ts — последняя смена статуса; очередь и job_info запуска не дают', () => {
    const t = ev.job_state.ts;
    const state = (status: 'queued' | 'running' | 'paused' | 'done', ts: number): SourceEvent => ({ type: 'job_state', status, ts });
    expect(run([{ type: 'job_info', status: 'running' }])).toMatchObject({ started_ts: null, status_ts: null });
    expect(run([state('queued', t)])).toMatchObject({ started_ts: null, status_ts: t });
    const v = run([state('queued', t), state('running', t + 1000), state('paused', t + 2000), state('running', t + 3000), state('done', t + 9000)]);
    expect(v).toMatchObject({ started_ts: t + 1000, status_ts: t + 9000 });
    expect(run([state('running', t), { type: 'reset' }])).toMatchObject({ started_ts: null, status_ts: null });
  });
  it('собирает попытку кадра из событий фикстур', () => {
    const v = run([...happy, ev.job_done]);
    expect(v.status).toBe('running');
    expect(v.eta_s).toBe(30);
    expect(v.done).toBe(true);
    expect(v.frames[3]).toEqual([
      {
        worker: 'w1',
        assigned_ts: ev.frame_assigned.ts,
        invoice: ev.frame_encrypted.invoice,
        payment_hash: ev.frame_encrypted.payment_hash,
        nonce: ev.frame_encrypted.nonce,
        aad: ev.frame_encrypted.aad,
        preimage: ev.frame_paid.preimage,
        fee: 15_000,
        payment_ms: 120,
        paid_ts: ev.frame_paid.ts,
        verdict: 'PASS',
        verified_ts: ev.frame_verified.ts,
        ssim: 0.93,
        tile_score: 0.91,
        laplace_ratio: 0.88,
        verify_ms: 42,
      },
    ]);
  });

  it('CB и переназначение кадра другому воркеру дают вторую попытку', () => {
    const k = 4;
    const v = run([
      { ...ev.frame_assigned, k, worker: 'w2' },
      { ...ev.frame_encrypted, k, worker: 'w2', payment_hash: `0x${'aa'.repeat(32)}` },
      ev.circuit_breaker, // k=4, w2
      { ...ev.frame_assigned, k, worker: 'w3', ts: ev.circuit_breaker.ts + 1 },
      { ...ev.frame_encrypted, k, worker: 'w3', payment_hash: `0x${'bb'.repeat(32)}` },
      { ...ev.frame_paid, k },
      { ...ev.frame_verified, k },
    ]);
    const [a, b] = v.frames[k]!;
    expect(v.frames[k]).toHaveLength(2);
    expect(a).toMatchObject({ worker: 'w2', payment_hash: `0x${'aa'.repeat(32)}`, cb: { reason: 'GCM_AUTH_FAIL', loss: 15_015_000 } });
    expect(a!.verdict).toBeUndefined();
    expect(b).toMatchObject({ worker: 'w3', payment_hash: `0x${'bb'.repeat(32)}`, verdict: 'PASS' });
    expect(b!.cb).toBeUndefined();
    expect(v.breakers).toEqual([ev.circuit_breaker]);
  });

  it('повторный frame_assigned без следов заменяет попытку (кадр вернулся в очередь)', () => {
    const k = 0;
    const v = run([
      { ...ev.frame_assigned, k, worker: 'w1', ts: 100 },
      { ...ev.frame_assigned, k, worker: 'w2', ts: 200 },
    ]);
    expect(v.frames[k]).toEqual([{ worker: 'w2', assigned_ts: 200 }]);
  });

  it('после провала (encrypted, verified с провалом, CB) новое объявление добавляет попытку', () => {
    const k = 4;
    const v = run([
      { ...ev.frame_assigned, k, worker: 'w2' },
      { ...ev.frame_encrypted, k, worker: 'w2' },
      { ...ev.frame_paid, k },
      { ...ev.frame_verified, k, verdict: 'SSIM_FAIL' },
      { ...ev.circuit_breaker, k, worker: 'w2' },
      { ...ev.frame_assigned, k, worker: 'w3' },
    ]);
    expect(v.frames[k]!.map((a) => a.worker)).toEqual(['w2', 'w3']);
  });

  it('перевыдача после оплаты без вердикта и CB добавляет попытку, следы первой остаются', () => {
    const k = 2;
    const v = run([
      { ...ev.frame_assigned, k, worker: 'w1' },
      { ...ev.frame_encrypted, k, worker: 'w1' },
      { ...ev.frame_paid, k },
      { ...ev.frame_assigned, k, worker: 'w1' },
    ]);
    expect(v.frames[k]).toHaveLength(2);
    expect(v.frames[k]![0]).toMatchObject({ payment_hash: ev.frame_encrypted.payment_hash, preimage: ev.frame_paid.preimage });
  });

  it('CB до frame_encrypted: следующее объявление добавляет попытку, у первой cb', () => {
    const k = 6;
    const v = run([
      { ...ev.frame_assigned, k, worker: 'w1' },
      { ...ev.circuit_breaker, k, worker: 'w1', reason: 'INVOICE_FAIL' },
      { ...ev.frame_assigned, k, worker: 'w2' },
    ]);
    expect(v.frames[k]).toHaveLength(2);
    expect(v.frames[k]![0]!.cb?.reason).toBe('INVOICE_FAIL');
  });

  it('пауза: три кадра объявлены заново — по одной попытке', () => {
    const ks = [0, 1, 2];
    const v = run([
      ...ks.map((k) => ({ ...ev.frame_assigned, k, worker: 'w1' as const })),
      ...ks.map((k) => ({ ...ev.frame_assigned, k, worker: 'w1' as const, ts: 999 })),
    ]);
    for (const k of ks) expect(v.frames[k]).toEqual([{ worker: 'w1', assigned_ts: 999 }]);
  });

  it('начальные балансы — первое событие, текущие — последнее', () => {
    const later = { ...ev.balances, artist: 1, ts: ev.balances.ts + 1 };
    const v = run([ev.balances, later]);
    expect(v.initialBalances?.artist).toBe(ev.balances.artist);
    expect(v.balances?.artist).toBe(1);
  });

  it('reset перед повтором истории не дублирует кадры и CB', () => {
    const once = run([...happy, ev.circuit_breaker]);
    const twice = run([...happy, ev.circuit_breaker, { type: 'reset' }, ...happy, ev.circuit_breaker]);
    expect(twice).toEqual(once);
    expect(twice.frames[3]).toHaveLength(1);
  });

  it('неизвестный type не ломает состояние', () => {
    const before = run(happy);
    expect(jobReducer(before, { type: 'future', ts: 1 } as unknown as SourceEvent)).toBe(before);
  });

  it('не мутирует предыдущее состояние', () => {
    const before = run([ev.frame_assigned]);
    const snap = structuredClone(before);
    jobReducer(before, ev.frame_encrypted);
    expect(before).toEqual(snap);
  });
});
