// npm run test:e2e — приёмка против живого стенда на Pudge (ACCEPTANCE.md, тип e2e).
// E2E_BASE_URL — адрес стенда (https://…); CKB_RPC_URL — CKB RPC Pudge для проверки funding tx.
// Без E2E_BASE_URL сценарии пропускаются.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_THRESHOLDS, hexToBytes, sha256 } from '@framemesh/protocol';
import type { CbReason, CreateJobResponse, DemoSceneId, Hex, JobControlResponse, JobEvent, JobInfo, NetworkInfo, RogueMode, Shannons, WorkerId } from '@framemesh/protocol';

const BASE = process.env.E2E_BASE_URL?.replace(/\/$/, '');
const CKB_RPC = process.env.CKB_RPC_URL;
const skip = BASE ? false : 'E2E_BASE_URL не задан — стенд недоступен';
const WORKERS: WorkerId[] = ['w1', 'w2', 'w3'];
/** A-7: атака upscale стабильно доходит до тайла только на этой сцене — берём её везде. */
const SCENE: DemoSceneId = 'neon-fiber-crystal';
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}${path}`, init);
  assert.ok(r.ok, `${init?.method ?? 'GET'} ${path} → ${r.status}`);
  return (await r.json()) as T;
}

const post = <T>(path: string, body?: unknown) =>
  api<T>(path, body === undefined ? { method: 'POST' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const createJob = (frames: number) => post<CreateJobResponse>('/api/jobs', { scene_id: SCENE, frames });
const network = () => api<NetworkInfo>('/api/network');
/** Доля комиссии Hub из его каналов к воркерам (на Pudge 50 000 ppm = 5 %). */
const hubRate = (net: NetworkInfo) => net.channels.find((c) => c.from === 'hub')!.fee_ppm / 1e6;

interface Balances {
  artist: Shannons;
  hub: Shannons;
  workers: Record<WorkerId, Shannons>;
}

/** Балансы по каналам, как balances в событиях (A-3). */
function balancesOf(net: NetworkInfo): Balances {
  const ch = (from: string, to: string) => {
    const c = net.channels.find((x) => x.from === from && x.to === to);
    assert.ok(c, `нет канала ${from}→${to}`);
    return c;
  };
  const ah = ch('artist', 'hub');
  const hw = WORKERS.map((w) => ch('hub', w));
  return {
    artist: ah.local_balance,
    hub: ah.remote_balance + hw.reduce((s, c) => s + c.local_balance, 0),
    workers: Object.fromEntries(WORKERS.map((w, i) => [w, hw[i]!.remote_balance])) as Record<WorkerId, Shannons>,
  };
}

/** Поток событий джоба (история приходит при подключении): `done` — все события до job_done. */
function watch(jobId: string, timeoutMs: number) {
  const events: JobEvent[] = [];
  const waiters: { pred: (e: JobEvent) => boolean; ok: (e: JobEvent) => void }[] = [];
  const ws = new WebSocket(`${BASE!.replace(/^http/, 'ws')}/ws/jobs/${jobId}`);
  const done = new Promise<JobEvent[]>((ok, fail) => {
    const timer = setTimeout(() => (ws.close(), fail(new Error(`нет job_done за ${timeoutMs} мс`))), timeoutMs);
    ws.onmessage = (m) => {
      const e = JSON.parse(String(m.data)) as JobEvent;
      events.push(e);
      for (const w of waiters.splice(0)) (w.pred(e) ? w.ok : () => waiters.push(w))(e);
      if (e.type !== 'job_done') return;
      clearTimeout(timer);
      ws.close();
      ok(events);
    };
    ws.onerror = () => (clearTimeout(timer), fail(new Error('ошибка WS')));
  });
  done.catch(() => {}); // сценарий может закрыть поток раньше (Cancel) и не ждать done
  /** первое событие (уже пришедшее или будущее), подходящее под условие */
  const until = (pred: (e: JobEvent) => boolean) =>
    new Promise<JobEvent>((ok) => {
      const seen = events.find(pred);
      if (seen) ok(seen);
      else waiters.push({ pred, ok });
    });
  return { events, done, until, close: () => ws.close() };
}

const collectEvents = (jobId: string, timeoutMs: number) => watch(jobId, timeoutMs).done;
const ofType = <T extends JobEvent['type']>(events: JobEvent[], type: T) => events.filter((e): e is Extract<JobEvent, { type: T }> => e.type === type);
/** Последний вердикт по каждому кадру. */
const finalVerdicts = (events: JobEvent[]) => new Map(ofType(events, 'frame_verified').map((e) => [e.k, e.verdict]));

test('AC-7 стенд готов', { skip }, async (t) => {
  const health = await fetch(`${BASE}/api/health`);
  assert.equal(health.status, 200, 'health');
  const net = await api<NetworkInfo>('/api/network');
  const roles = new Set(net.nodes.map((n) => n.role));
  assert.deepEqual([...roles].sort(), ['artist', 'hub', 'w1', 'w2', 'w3']);
  for (const n of net.nodes) assert.match(n.node_id, /^0x[0-9a-f]+$/, `node_id ${n.role}`);
  for (const [from, to] of [['artist', 'hub'], ...WORKERS.map((w) => ['hub', w])]) {
    assert.ok(net.channels.some((c) => c.from === from && c.to === to && c.ready), `канал ${from}→${to} не ChannelReady`);
  }
  if (net.simulated) return t.diagnostic('сеть подменена (simulated): пиры Pudge, комиссия 5 % и funding tx не проверяются');
  assert.equal(hubRate(net), 0.05, 'комиссия Hub не 5 %');
  const ours = new Set(net.nodes.map((n) => n.node_id));
  assert.ok(net.hub_peers.some((p) => !ours.has(p)), 'у Hub нет публичной ноды Pudge в пирах');
  for (const c of net.channels) {
    assert.match(net.explorer_tx_url.replace('{tx}', c.funding_tx), /^https:\/\/pudge\.explorer\.nervos\.org\/transaction\/0x[0-9a-f]{64}$/);
    if (!CKB_RPC) continue;
    const r = await fetch(CKB_RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'get_transaction', params: [c.funding_tx] }),
    });
    const body = (await r.json()) as { result?: { transaction: unknown } | null };
    assert.ok(body.result?.transaction, `funding tx ${c.funding_tx} не найдена в CKB`);
  }
});

test('AC-8 джоб из 10 кадров', { skip, timeout: 15 * 60_000 }, async () => {
  const net = await network();
  const before = balancesOf(net);
  const job = await createJob(10);
  const events = await collectEvents(job.job_id, 14 * 60_000);
  const after = balancesOf(await network());

  const verdicts = new Map<number, string>();
  const hashes = new Map<number, Hex>();
  const earners = new Set<WorkerId>();
  let paid = 0;
  for (const e of events) {
    if (e.type === 'frame_encrypted') {
      hashes.set(e.k, e.payment_hash);
      earners.add(e.worker);
    }
    if (e.type === 'frame_verified') verdicts.set(e.k, e.verdict);
    if (e.type === 'frame_paid') {
      paid++;
      assert.equal(await sha256(hexToBytes(e.preimage)), hashes.get(e.k), `SHA-256(preimage) ≠ payment_hash, k=${e.k}`);
    }
  }
  assert.deepEqual([...verdicts.keys()].sort((a, b) => a - b), [...Array(10).keys()]);
  assert.ok([...verdicts.values()].every((v) => v === 'PASS'), `не все PASS: ${[...verdicts.values()]}`);

  const dArtist = before.artist - after.artist;
  const dHub = after.hub - before.hub;
  const dWorkers = WORKERS.reduce((s, w) => s + after.workers[w] - before.workers[w], 0);
  assert.equal(dArtist, dWorkers + dHub, 'Δartist ≠ Δworkers + hub_fee');
  assert.ok(Math.abs(dHub - dWorkers * hubRate(net)) <= paid, `hub_fee ${dHub} ≠ ${hubRate(net) * 100}% от ${dWorkers}`);
  for (const w of WORKERS) {
    const earned = after.workers[w] - before.workers[w];
    assert.equal(earned > 0, earners.has(w), `${w}: заработал ${earned}, кадры ${earners.has(w)}`);
  }
});

/** AC-9…AC-11: W2 жульничает в джобе из 10 кадров; общие ожидания SPEC §5.3, §5.4. */
async function attack(mode: RogueMode, reason: CbReason) {
  const before = balancesOf(await network());
  await post('/api/demo/rogue', { worker: 'w2', mode });
  const job = await createJob(10);
  const events = await collectEvents(job.job_id, 14 * 60_000);
  const after = balancesOf(await network());
  const { price } = await api<JobInfo>(`/api/jobs/${job.job_id}`);

  const trips = ofType(events, 'circuit_breaker');
  assert.equal(trips.length, 1, `circuit_breaker: ${JSON.stringify(trips)}`);
  const cb = trips[0]!;
  const at = events.indexOf(cb);
  assert.deepEqual([cb.worker, cb.reason], ['w2', reason]);
  // потеря — цена кадра + комиссия оплаты, после которой кадр провалил проверку
  const lost = ofType(events.slice(0, at), 'frame_paid').findLast((e) => e.k === cb.k);
  assert.ok(lost, 'нет оплаты проваленного кадра до CB');
  assert.equal(cb.loss, price + lost.fee, 'loss ≠ цена + комиссия');
  const paid = ofType(events, 'frame_paid');
  assert.equal(paid.length, 11, 'оплат должно быть 11: 10 кадров и один потерянный');
  assert.equal(before.artist - after.artist, paid.reduce((s, e) => s + price + e.fee, 0), 'Δartist ≠ 11 × (цена + комиссия)');
  // кадр переназначен честному воркеру, W2 до конца джоба без кадров, все 10 кадров в итоге PASS
  const again = ofType(events.slice(at), 'frame_assigned');
  assert.ok(again.some((e) => e.k === cb.k && e.worker !== 'w2'), 'кадр не переназначен W1/W3');
  assert.ok(!again.some((e) => e.worker === 'w2'), 'W2 получил кадр после CB');
  const verdicts = finalVerdicts(events);
  assert.equal(verdicts.size, 10);
  assert.ok([...verdicts.values()].every((v) => v === 'PASS'), `не все PASS: ${[...verdicts.values()]}`);
  // вердикт проваленной попытки
  const failed = ofType(events.slice(0, at), 'frame_verified').findLast((e) => e.k === cb.k);
  assert.equal(failed?.verdict, reason);
  return failed!;
}

test('AC-9 атака wrong_key', { skip, timeout: 20 * 60_000 }, async () => {
  await attack('wrong_key', 'GCM_AUTH_FAIL');
  // режим после CB сброшен: в следующем джобе W2 снова получает кадры и проходит проверку
  const events = await collectEvents((await createJob(9)).job_id, 14 * 60_000);
  assert.ok(ofType(events, 'frame_assigned').some((e) => e.worker === 'w2'), 'W2 не получил кадров в следующем джобе');
  assert.equal(ofType(events, 'circuit_breaker').length, 0, 'режим rogue не сброшен после CB');
});

test('AC-10 атака garbage', { skip, timeout: 15 * 60_000 }, async () => {
  await attack('garbage', 'SSIM_FAIL');
});

test('AC-11 атака upscale', { skip, timeout: 15 * 60_000 }, async () => {
  const failed = await attack('upscale', 'TILE_FAIL');
  assert.ok(failed.ssim !== null && failed.ssim >= DEFAULT_THRESHOLDS.ssim_min, `ssim ${failed.ssim} < SSIM_MIN: атака поймана первой ступенью`);
});

test('AC-12 Pause, Resume, Cancel', { skip, timeout: 20 * 60_000 }, async () => {
  const job = await createJob(24);
  const stream = watch(job.job_id, 18 * 60_000);
  let paid = 0;
  await stream.until((e) => e.type === 'frame_paid' && ++paid === 3);
  const paused = await post<JobControlResponse>(`/api/jobs/${job.job_id}/pause`);
  assert.equal(paused.status, 'paused');
  const paidAtPause = ofType(stream.events, 'frame_paid').length;
  await sleep(2_000); // платежи в полёте завершаются
  const settled = balancesOf(await network()).artist;
  await sleep(8_000);
  assert.equal(ofType(stream.events, 'frame_paid').length, paidAtPause, 'новые frame_paid за 10 с после ответа на Pause');
  assert.equal(balancesOf(await network()).artist, settled, 'local_balance Artist изменился на паузе');
  assert.equal((await post<JobControlResponse>(`/api/jobs/${job.job_id}/resume`)).status, 'running');
  const verdicts = finalVerdicts(await stream.done);
  assert.equal(verdicts.size, 24);
  assert.ok([...verdicts.values()].every((v) => v === 'PASS'), `не все PASS: ${[...verdicts.values()]}`);

  // Cancel снимает lock: следующий джоб стартует сразу
  const second = await createJob(24);
  const s2 = watch(second.job_id, 60_000);
  await s2.until((e) => e.type === 'frame_assigned');
  assert.equal((await post<JobControlResponse>(`/api/jobs/${second.job_id}/cancel`)).status, 'cancelled');
  s2.close();
  const third = await createJob(3);
  assert.equal(third.status, 'running', 'после Cancel новый джоб не стартовал сразу');
  await collectEvents(third.job_id, 5 * 60_000);
});

test('AC-15 очередь и rate limit', { skip, timeout: 20 * 60_000 }, async () => {
  const first = await createJob(6);
  const second = await createJob(3);
  assert.equal(second.status, 'queued');
  assert.equal(typeof second.eta_s, 'number', 'у джоба в очереди нет eta_s');
  const [a, b] = await Promise.all([collectEvents(first.job_id, 10 * 60_000), collectEvents(second.job_id, 15 * 60_000)]);
  const firstDone = a.at(-1)!.ts;
  const secondRunning = ofType(b, 'job_state').find((e) => e.status === 'running');
  assert.ok(secondRunning && secondRunning.ts >= firstDone, 'второй джоб стал running до конца первого');
  assert.ok(ofType(b, 'frame_assigned').every((e) => e.ts >= firstDone), 'кадры второго джоба назначались, пока шёл первый');

  // серия сверх лимита с одного адреса: 429; созданные джобы отменяем, чтобы не занимать стенд
  const created: string[] = [];
  let limited = false;
  for (let i = 0; i < 200 && !limited; i++) {
    const r = await fetch(`${BASE}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene_id: SCENE, frames: 1 }) });
    if (r.ok) created.push(((await r.json()) as CreateJobResponse).job_id);
    else if (r.status === 429) limited = true;
    else if (r.status !== 503) assert.fail(`POST /api/jobs → ${r.status}`); // 503 — очередь полна, это не лимит по адресу
    else await sleep(500);
  }
  for (const id of created) await fetch(`${BASE}/api/jobs/${id}/cancel`, { method: 'POST' });
  assert.ok(limited, 'сверх лимита не пришёл 429');
});
