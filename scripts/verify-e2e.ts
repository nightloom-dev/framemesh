// npm run test:e2e — приёмка против живого стенда на Pudge (ACCEPTANCE.md, тип e2e).
// E2E_BASE_URL — адрес стенда (https://…); CKB_RPC_URL — CKB RPC Pudge для проверки funding tx.
// Без E2E_BASE_URL сценарии пропускаются.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hexToBytes, sha256 } from '@framemesh/protocol';
import type { CreateJobResponse, Hex, JobEvent, NetworkInfo, Shannons, WorkerId } from '@framemesh/protocol';

const BASE = process.env.E2E_BASE_URL?.replace(/\/$/, '');
const CKB_RPC = process.env.CKB_RPC_URL;
const skip = BASE ? false : 'E2E_BASE_URL не задан — стенд недоступен';
const WORKERS: WorkerId[] = ['w1', 'w2', 'w3'];

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${BASE}${path}`, init);
  assert.ok(r.ok, `${init?.method ?? 'GET'} ${path} → ${r.status}`);
  return (await r.json()) as T;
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

/** Все события джоба до job_done (история приходит при подключении). */
function collectEvents(jobId: string, timeoutMs: number): Promise<JobEvent[]> {
  const events: JobEvent[] = [];
  const ws = new WebSocket(`${BASE!.replace(/^http/, 'ws')}/ws/jobs/${jobId}`);
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => (ws.close(), fail(new Error(`нет job_done за ${timeoutMs} мс`))), timeoutMs);
    ws.onmessage = (m) => {
      const e = JSON.parse(String(m.data)) as JobEvent;
      events.push(e);
      if (e.type !== 'job_done') return;
      clearTimeout(timer);
      ws.close();
      ok(events);
    };
    ws.onerror = () => (clearTimeout(timer), fail(new Error('ошибка WS')));
  });
}

test('AC-7 стенд готов', { skip }, async () => {
  const health = await fetch(`${BASE}/api/health`);
  assert.equal(health.status, 200, 'health');
  const net = await api<NetworkInfo>('/api/network');
  const roles = new Set(net.nodes.map((n) => n.role));
  assert.deepEqual([...roles].sort(), ['artist', 'hub', 'w1', 'w2', 'w3']);
  for (const n of net.nodes) assert.match(n.node_id, /^0x[0-9a-f]+$/, `node_id ${n.role}`);
  for (const [from, to] of [['artist', 'hub'], ...WORKERS.map((w) => ['hub', w])]) {
    assert.ok(net.channels.some((c) => c.from === from && c.to === to && c.ready), `канал ${from}→${to} не ChannelReady`);
  }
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
  const before = balancesOf(await api<NetworkInfo>('/api/network'));
  const job = await api<CreateJobResponse>('/api/jobs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 10 }),
  });
  const events = await collectEvents(job.job_id, 14 * 60_000);
  const after = balancesOf(await api<NetworkInfo>('/api/network'));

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
  assert.ok(Math.abs(dHub - dWorkers * 0.05) <= paid, `hub_fee ${dHub} ≠ 5% от ${dWorkers}`);
  for (const w of WORKERS) {
    const earned = after.workers[w] - before.workers[w];
    assert.equal(earned > 0, earners.has(w), `${w}: заработал ${earned}, кадры ${earners.has(w)}`);
  }
});

