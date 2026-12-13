// Синтетическая запись Replay с настоящими шифротекстами (PHASE0 §4, формат — ReplayManifest в protocol).
// Запуск: npm run replay:synthetic -w apps/web. Детерминирована: seed, ключи/nonce из PRNG, ts от фиксированной даты.
// ssim/tile_score/laplace_ratio честных кадров — из настоящего verifyFrame; verify_ms — из PRNG (8–15 мс).
// Сгенерировано на Node v24.15.0: сжатие zlib в encodePng зависит от версии Node, на другой записи побайтно не совпадут.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import {
  REF_WIDTH, bytesToHex, encodeAad, hexToBytes, encodePng, encryptFrame, invoiceDescription, sha256, toBase64, fromBase64, verifyFrame,
} from '@framemesh/protocol';
import type {
  FrameMetrics, JobEvent, NetworkInfo, ReplayManifest, RgbaImage, Shannons, Verdict, WorkerId,
} from '@framemesh/protocol';
import { fixtures } from '@framemesh/protocol/fixtures';

const W = 480;
const H = 270;
const FRAMES = 12;
const PRICE: Shannons = 15_000_000;
const FEE_PPM = 50_000; // комиссия Hub 5% (SPEC §4.7), как fee_ppm каналов
const FEE: Shannons = (PRICE * FEE_PPM) / 1_000_000;
const BAD_K = 5;
const BAD_WORKER: WorkerId = 'w2';
const OUT = new URL('../public/replay/synthetic/', import.meta.url);

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(0xf4a3e5);
const between = (lo: number, hi: number) => lo + rnd() * (hi - lo);
const ms = (lo: number, hi: number) => Math.round(between(lo, hi));
const rbytes = (n: number) => bytesToHex(Uint8Array.from({ length: n }, () => Math.floor(rnd() * 256)));

/** Центр движущейся фигуры кадра k. */
const shape = (k: number) => ({ cx: 90 + k * 28, cy: 135 + 70 * Math.sin(k * 0.6) });

/** f(x,y,k): цвет в точке полного кадра (x,y в пикселях 480×270, дробные — для суперсэмплинга). */
function f(x: number, y: number, k: number): [number, number, number] {
  let r = 90 + 80 * Math.sin(x / 150 + k * 0.25);
  let g = 70 + 60 * Math.sin(y / 90 + x / 300);
  let b = 150 + 70 * Math.cos((x + y) / 200 - k * 0.2);
  const { cx, cy } = shape(k);
  const d = Math.hypot(x - cx, y - cy);
  const inside = Math.min(1, Math.max(0, (46 - d) / 2)); // край шириной 2 px
  const tex = 40 * Math.sin(x * 0.9) * Math.sin(y * 0.7) + 25 * Math.sin((x + y) * 0.45);
  r += inside * (150 + tex - r);
  g += inside * (120 + tex * 0.8 - g);
  b += inside * (40 + tex * 0.5 - b);
  return [r, g, b];
}

/** Растр размера w×h: суперсэмплинг n×n на пиксель, координаты — в системе полного кадра. */
function raster(w: number, h: number, k: number, n: number): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  const s = W / w;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < n; sy++)
        for (let sx = 0; sx < n; sx++) {
          const c = f((i + (sx + 0.5) / n) * s, (j + (sy + 0.5) / n) * s, k);
          for (let q = 0; q < 3; q++) acc[q] += c[q];
        }
      data.set([acc[0] / n ** 2, acc[1] / n ** 2, acc[2] / n ** 2, 255], (j * w + i) * 4);
    }
  }
  return { width: w, height: h, data };
}

const crop = (img: RgbaImage, x: number, y: number, size: number): RgbaImage => {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let j = 0; j < size; j++)
    data.set(img.data.subarray(((y + j) * img.width + x) * 4, ((y + j) * img.width + x + size) * 4), j * size * 4);
  return { width: size, height: size, data };
};

const workers: WorkerId[] = ['w1', 'w2', 'w3'];
const nodeId = (w: WorkerId) => fixtures.networkInfo.nodes.find((n) => n.role === w)!.node_id;
const T0 = Date.parse('2026-12-13T10:42:00Z');
const job_id = 'job-synthetic-1';

const ARTIST0 = 100_000_000_000;
const HUB_CH0 = 10_000_000_000;
const HUB0 = 3 * HUB_CH0;
const network: NetworkInfo = {
  ...fixtures.networkInfo,
  channels: fixtures.networkInfo.channels.map((c) => ({
    ...c,
    local_balance: c.from === 'artist' ? ARTIST0 : HUB_CH0,
    remote_balance: 0,
    fee_ppm: FEE_PPM,
  })),
};

const events: JobEvent[] = [];
const metrics: FrameMetrics[] = [];
const bal = { artist: ARTIST0, hub: HUB0, workers: { w1: 0, w2: 0, w3: 0 } as Record<WorkerId, Shannons> };
const free: Record<WorkerId, number> = { w1: T0 + 1000, w2: T0 + 1000, w3: T0 + 1000 };
const dead = new Set<WorkerId>();
const files: [string, Uint8Array | string][] = [];

const framePng: RgbaImage[] = [];
const refRefs: string[] = [];
for (let k = 0; k < FRAMES; k++) {
  framePng.push(raster(W, H, k, 1));
  refRefs.push(toBase64(await encodePng(raster(REF_WIDTH, Math.round((H * REF_WIDTH) / W), k, 2)))); // REF_SPP = 4
}

/** Тайл в зоне текстуры (круг фигуры); повторная попытка получает другое место (SPEC §5.3). */
async function tileFor(k: number, attempt: number) {
  const { cx, cy } = shape(k);
  const x = Math.min(W - 64, Math.max(0, Math.round(cx) - 32 + 16 * attempt));
  const y = Math.min(H - 64, Math.max(0, Math.round(cy) - 32 - 12 * attempt));
  return { x, y, tile: toBase64(await encodePng(crop(framePng[k]!, x, y, 64))) };
}

async function renderFrame(k: number, worker: WorkerId, start: number, attempt: number): Promise<number> {
  const aad = encodeAad(job_id, k, nodeId(worker));
  const preimage = rbytes(32);
  const payment_hash = await sha256(hexToBytes(preimage));
  const rogue = worker === BAD_WORKER && k === BAD_K && !dead.has(worker);
  const png = await encodePng(framePng[k]);
  const { nonce, ct } = await encryptFrame(png, aad, { key: rogue ? rbytes(32) : preimage, nonce: rbytes(12) });
  const render_ms = ms(1500, 2800);
  const encrypt_ms = ms(6, 14);
  const payment_ms = ms(90, 190);
  const verify_ms = ms(8, 15);
  const tEnc = start + render_ms + encrypt_ms;
  const tPaid = tEnc + ms(40, 90) + payment_ms;
  const tVer = tPaid + verify_ms;
  const verdict: Verdict = rogue ? 'GCM_AUTH_FAIL' : 'PASS';
  const { x, y, tile } = await tileFor(k, attempt);
  const real = rogue ? null : await verifyFrame({
    ct, nonce, aad, payment_hash, preimage, ref_png: fromBase64(refRefs[k]!), tile_png: fromBase64(tile), x, y,
  });
  if (real && real.verdict !== 'PASS') throw new Error(`k=${k}: честный кадр не прошёл verifyFrame: ${real.verdict}`);

  events.push({ type: 'frame_assigned', ts: start, k, worker });
  events.push({
    type: 'frame_encrypted', ts: tEnc, k, worker, payment_hash, nonce, aad,
    invoice: `fibt${PRICE + FEE}n1p${payment_hash.slice(2)}d${invoiceDescription(job_id, k).replace(/\W/g, '')}`,
  });
  events.push({ type: 'frame_paid', ts: tPaid, k, preimage, fee: FEE, payment_ms });
  events.push(
    rogue
      ? { type: 'frame_verified', ts: tVer, k, ssim: null, tile_score: null, laplace_ratio: null, verify_ms, verdict }
      : {
          type: 'frame_verified', ts: tVer, k, verdict, verify_ms,
          ssim: real!.ssim, tile_score: real!.tile_score, laplace_ratio: real!.laplace_ratio,
        },
  );
  metrics.push({ k, worker, render_ms, encrypt_ms, payment_ms, verify_ms, blob_bytes: ct.length, fee: FEE, verdict });
  files.push([`blobs/${payment_hash}.bin`, ct]);
  files.push([`refs/${payment_hash}.json`, JSON.stringify({ k, x, y, ref_png: refRefs[k], tile_png: tile })]);
  if (rogue) {
    dead.add(worker);
    events.push({ type: 'circuit_breaker', ts: tVer + 3, k, worker, reason: 'GCM_AUTH_FAIL', loss: PRICE + FEE });
    free[worker] = Infinity;
    return tVer + 3;
  }
  free[worker] = tVer;
  return tVer;
}

const pick = (after = 0) =>
  workers.filter((w) => !dead.has(w)).sort((a, b) => Math.max(free[a], after) - Math.max(free[b], after))[0];

events.push({ type: 'job_state', ts: T0, status: 'queued', position: 0, eta_s: 30 });
events.push({ type: 'job_state', ts: T0 + 600, status: 'running' });
for (let k = 0; k < FRAMES; k++) {
  const w = k === BAD_K ? BAD_WORKER : pick();
  const cb = await renderFrame(k, w, free[w], 0);
  if (k === BAD_K) {
    const w2 = pick(cb);
    await renderFrame(k, w2, Math.max(cb + 20, free[w2]), 1);
  }
}
const end = Math.max(...events.map((e) => e.ts)) + 50;
events.push({ type: 'job_state', ts: end, status: 'done' });
events.push({ type: 'job_done', ts: end + 1 });
events.sort((a, b) => a.ts - b.ts); // стабильная: равные ts сохраняют порядок вставки

// Балансы считаем по отсортированным событиям: снимок сразу после каждого frame_paid (A-3).
const timeline: JobEvent[] = [];
const snap = (ts: number): JobEvent => ({ type: 'balances', ts, artist: bal.artist, hub: bal.hub, workers: { ...bal.workers } });
const encWorker = new Map<number, WorkerId>();
for (const e of events) {
  timeline.push(e);
  if (e.type === 'job_state' && e.status === 'running') timeline.push(snap(e.ts));
  if (e.type === 'frame_encrypted') encWorker.set(e.k, e.worker);
  if (e.type === 'frame_paid') {
    bal.artist -= PRICE + e.fee;
    bal.hub += e.fee;
    bal.workers[encWorker.get(e.k)!] += PRICE;
    timeline.push(snap(e.ts));
  }
}

const manifest: ReplayManifest = {
  version: 1, run: 'synthetic', job_id, scene: 'neon-fiber-crystal', frames: FRAMES, price: PRICE,
  started_at: new Date(T0).toISOString().replace('.000', ''), network,
};
const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
files.push(['manifest.json', JSON.stringify(manifest, null, 2) + '\n']);
files.push(['events.jsonl', jsonl(timeline)]);
files.push(['metrics.jsonl', jsonl(metrics)]);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(new URL('blobs/', OUT), { recursive: true });
mkdirSync(new URL('refs/', OUT), { recursive: true });
for (const [name, body] of files) writeFileSync(new URL(name, OUT), body);
console.log(`replay/synthetic: ${files.length} файлов`);
