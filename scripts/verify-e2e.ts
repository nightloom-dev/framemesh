// npm run test:e2e — приёмка против живого стенда на Pudge (ACCEPTANCE.md, тип e2e).
// E2E_BASE_URL — адрес стенда (https://…); CKB_RPC_URL — CKB RPC Pudge для проверки funding tx и anchor (AC-13).
// Без E2E_BASE_URL сценарии пропускаются. E2E_REPLAY_DIR — каталог записей coordinator (REPLAY_DIR), когда тест
// идёт на машине стенда: по нему AC-17 читает metrics.jsonl джоба.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { request } from 'node:http';
import { request as requestTls } from 'node:https';
import { connect } from 'node:net';
import { gzipSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { DEFAULT_THRESHOLDS, hexToBytes, merkleRoot, sha256, summarizeMetrics } from '@framemesh/protocol';
import { metricsTable, readMetrics } from './metrics.ts';
import type { AnchorResponse, CbReason, CreateJobResponse, DemoSceneId, Hex, JobControlResponse, JobEvent, JobInfo, NetworkInfo, RogueMode, Shannons, WorkerId } from '@framemesh/protocol';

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
/** Создание джобов ограничено по числу в минуту на адрес, а сценарии идут подряд: на 429 ждём и повторяем. */
async function retry429<T extends { status: number }>(send: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    const r = await send();
    if (r.status !== 429 || i >= 15) return r;
    await sleep(5_000);
  }
}
async function createJob(frames: number): Promise<CreateJobResponse> {
  const r = await retry429(() =>
    fetch(`${BASE}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene_id: SCENE, frames }) }),
  );
  assert.ok(r.ok, `POST /api/jobs → ${r.status}`);
  return (await r.json()) as CreateJobResponse;
}
const network = () => api<NetworkInfo>('/api/network');
/** Доля комиссии Hub из его каналов к воркерам (на Pudge 50 000 ppm = 5 %). */
const hubRate = (net: NetworkInfo) => net.channels.find((c) => c.from === 'hub')!.fee_ppm / 1e6;

/** Запрос к CKB RPC (Pudge). */
async function ckb<T>(method: string, params: unknown[]): Promise<T> {
  const r = await fetch(CKB_RPC!, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
  });
  const body = (await r.json()) as { result?: T; error?: { message: string } };
  assert.ok(!body.error, `${method}: ${body.error?.message}`);
  return body.result as T;
}
interface CkbTx {
  transaction: {
    inputs: { previous_output: { tx_hash: Hex; index: string } }[];
    outputs: { type: { code_hash: Hex; hash_type: string; args: Hex } | null }[];
    outputs_data: Hex[];
  };
  tx_status: { status: string };
}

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
    assert.ok((await ckb<CkbTx | null>('get_transaction', [c.funding_tx]))?.transaction, `funding tx ${c.funding_tx} не найдена в CKB`);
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

test('AC-17 метрики на 30 кадрах', { skip: skip || (process.env.E2E_REPLAY_DIR ? false : 'E2E_REPLAY_DIR не задан — metrics.jsonl недоступен'), timeout: 20 * 60_000 }, async () => {
  const job = await createJob(30);
  await collectEvents(job.job_id, 18 * 60_000);
  const file = join(process.env.E2E_REPLAY_DIR!, job.job_id, 'metrics.jsonl');
  // запись дописывается после job_done (ждёт поздние оплаты)
  for (let i = 0; i < 60 && !(existsSync(file) && readFileSync(file, 'utf8').trim().split('\n').length >= 30); i++) await sleep(1_000);
  const rows = readMetrics(file);
  assert.equal(rows.length, 30, 'строк metrics.jsonl');
  for (const r of rows) {
    for (const f of ['k', 'render_ms', 'encrypt_ms', 'payment_ms', 'verify_ms', 'blob_bytes', 'fee'] as const) {
      assert.equal(typeof r[f], 'number', `кадр ${r.k}: поле ${f}`);
    }
    assert.ok(WORKERS.includes(r.worker) && r.blob_bytes > 0 && r.payment_ms > 0 && r.verify_ms > 0, `кадр ${r.k}: ${JSON.stringify(r)}`);
    assert.ok(r.render_ms > 0, `кадр ${r.k}: render_ms = 0 — воркер не прислал замер рендера`);
  }
  const summary = summarizeMetrics(rows);
  assert.deepEqual([summary.frames, summary.passed, summary.success_rate], [30, 30, 1]);
  const table = metricsTable(summary);
  assert.match(table, /\| Payment[^|]*\| \d+ \| \d+ \|/);
  assert.match(table, /\| Verify[^|]*\| \d+ \| \d+ \|/);
  console.log(table);
});

/**
 * multipart POST /api/jobs с файлом сцены; код ответа и тело. Не fetch: на слишком большой файл сервер отвечает 413,
 * не дочитав тело, и рвёт соединение — клиент, который продолжает писать, теряет ответ. Поэтому тело идёт
 * кусками, и после ответа запись прекращается.
 */
function uploadScene(body: Uint8Array): Promise<{ status: number; text: string }> {
  const boundary = `----framemesh${Date.now()}`;
  const part = (name: string, extra = '') => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"${extra}\r\n`;
  const payload = Buffer.concat([
    Buffer.from(`${part('frames')}\r\n1\r\n${part('blend', '; filename="scene.blend"')}Content-Type: application/octet-stream\r\n\r\n`),
    body,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const url = new URL(`${BASE}/api/jobs`);
  return new Promise((ok, fail) => {
    const req = (url.protocol === 'https:' ? requestTls : request)(url, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': payload.length },
    });
    let answered = false;
    req.on('response', (res) => {
      answered = true;
      let text = '';
      res.on('data', (c) => (text += String(c)));
      const done = () => ok({ status: res.statusCode ?? 0, text });
      res.on('end', done);
      res.on('error', done);
    });
    req.on('error', (e) => setTimeout(() => answered || fail(e), 500));
    void (async () => {
      const CHUNK = 256 * 1024;
      for (let at = 0; at < payload.length && !answered; at += CHUNK) {
        if (!req.write(payload.subarray(at, at + CHUNK))) await new Promise((r) => req.once('drain', r));
        await sleep(2); // даём прийти раннему ответу
      }
      if (!answered) req.end();
    })();
  });
}

test('AC-21 проверка загружаемого файла', { skip, timeout: 5 * 60_000 }, async () => {
  // сцены в репо сохранены со сжатием Blender (zstd): «обычный» .blend — распакованный
  const packed = readFileSync(join(import.meta.dirname, '../scenes/neon-fiber-crystal.blend'));
  const plain = packed.subarray(0, 7).toString() === 'BLENDER' ? packed : zstdDecompressSync(packed);
  assert.equal(plain.subarray(0, 7).toString(), 'BLENDER', 'сцена не распаковалась в .blend');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const upload = async (body: Uint8Array) => {
    const r = await retry429(() => uploadScene(body));
    // принятый файл создаёт джоб: отменяем, чтобы не занимать стенд
    if (r.status === 200) await fetch(`${BASE}/api/jobs/${(JSON.parse(r.text) as CreateJobResponse).job_id}/cancel`, { method: 'POST' });
    return r.status;
  };
  assert.equal(await upload(png), 400, 'PNG под именем .blend');
  assert.equal(await upload(new Uint8Array(26 * 1024 * 1024)), 413, 'файл 26 МБ');
  assert.equal(await upload(gzipSync(plain)), 200, '.blend в gzip');
  assert.equal(await upload(zstdCompressSync(plain)), 200, '.blend в zstd');
  assert.equal(await upload(gzipSync(png)), 400, 'gzip не-Blender файла');
  assert.equal(await upload(plain), 200, 'обычный .blend');
});

/** Data Reputation Cell (SPEC §7.2): JSON в UTF-8; чужие данные — null. */
function reputationOf(data: Hex): { receipt: { job_id: string; verified: number; failed: number; cb_trips: number; merkle_root: Hex } | null } | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(hexToBytes(data))) as { kind?: string } | null;
    return v?.kind === 'framemesh-reputation' ? (v as ReturnType<typeof reputationOf>) : null;
  } catch {
    return null;
  }
}

test('AC-13 anchor на L1', { skip: skip || (CKB_RPC ? false : 'CKB_RPC_URL не задан — транзакцию anchor не проверить'), timeout: 40 * 60_000 }, async (t) => {
  /** Чистый джоб до конца и anchor дважды; транзакция из цепи и её выход с Reputation Cell. null — L1 на стенде выключен. */
  const anchored = async (frames: number) => {
    const job = await createJob(frames);
    const events = await collectEvents(job.job_id, 15 * 60_000);
    const anchor = async () => {
      // 409, пока платежи джоба ещё в полёте
      for (let i = 0; ; i++) {
        const r = await fetch(`${BASE}/api/jobs/${job.job_id}/anchor`, { method: 'POST' });
        if (r.status !== 409 || i >= 30) return r;
        await sleep(2_000);
      }
    };
    const first = await anchor();
    if (first.status === 503) return null;
    assert.equal(first.status, 200, `anchor → ${first.status}`);
    const { tx_hash } = (await first.json()) as AnchorResponse;
    assert.match(tx_hash, /^0x[0-9a-f]{64}$/);
    assert.equal(((await (await anchor()).json()) as AnchorResponse).tx_hash, tx_hash, 'повторный anchor дал другой tx_hash');

    let tx: CkbTx | null = null;
    for (let i = 0; i < 120 && tx?.tx_status.status !== 'committed'; i++) {
      if (i) await sleep(2_000);
      tx = await ckb<CkbTx | null>('get_transaction', [tx_hash]);
    }
    assert.equal(tx?.tx_status.status, 'committed', `anchor ${tx_hash} не закоммичен за 4 минуты`);
    const cells = tx!.transaction.outputs
      .map((o, index) => ({ index, type: o.type, data: reputationOf(tx!.transaction.outputs_data[index]!) }))
      .filter((c) => c.type && c.data);
    assert.equal(cells.length, 1, 'в транзакции anchor не одна Reputation Cell');
    const cell = cells[0]!;

    // receipt: счётчики чистого джоба и merkle root по payment_hash оплаченных кадров в порядке оплаты
    const paid = ofType(events, 'frame_paid').map(
      (p) => ofType(events.slice(0, events.indexOf(p)), 'frame_encrypted').findLast((e) => e.k === p.k)!.payment_hash,
    );
    assert.deepEqual(cell.data!.receipt, { job_id: job.job_id, verified: frames, failed: 0, cb_trips: 0, merkle_root: await merkleRoot(paid) });
    return { tx_hash, tx: tx!, cell };
  };

  const a = await anchored(10);
  if (!a) return t.skip('L1 на стенде выключен (503): anchor не проверяется');
  const b = (await anchored(3))!;
  assert.deepEqual(b.cell.type, a.cell.type, 'Type ID Reputation Cell сменился');
  assert.ok(
    b.tx.transaction.inputs.some((i) => i.previous_output.tx_hash === a.tx_hash && Number(i.previous_output.index) === a.cell.index),
    'следующий anchor не тратит выход предыдущего',
  );
});

// Статическая половина AC-16 (ports: только у Caddy) — apps/coordinator/test/infra-compose.test.ts.
test('AC-16 RPC закрыт снаружи', { skip: skip || (BASE!.startsWith('https://') ? false : 'проверяется публичный адрес стенда, не локальный'), timeout: 60_000 }, async () => {
  const host = new URL(BASE!).hostname;
  /** Принял ли порт TCP-соединение. */
  const open = (port: number) =>
    new Promise<boolean>((ok) => {
      const s = connect({ host, port, timeout: 5_000 });
      const done = (v: boolean) => (s.destroy(), ok(v));
      s.once('connect', () => done(true)).once('timeout', () => done(false)).once('error', () => done(false));
    });
  assert.equal(await open(443), true, '443 не отвечает — проверка была бы слепой');
  // порты стека за Caddy: RPC и p2p fnn, coordinator, CKB RPC, превью Studio
  const inner = [8227, 8228, 8080, 8114, 4173, 5173];
  assert.deepEqual((await Promise.all(inner.map(async (p) => ((await open(p)) ? p : 0)))).filter(Boolean), [], 'порты открыты снаружи');
});

// Последним: сценарий намеренно исчерпывает лимит создания джобов.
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
