import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FakeFnn } from '@framemesh/fnn/fixtures';
import { createFrameBlobs } from './blobs.ts';
import { createPaymentAgent } from './payments.ts';
import { createApiServer } from './server.ts';
import type { RefsJob } from './refs.ts';
import { DEMO_SCENES, decodePng, encodePng, encryptFrame, hexToBytes, sha256, verifyFrame } from '@framemesh/protocol';
import type { Hex, RgbaImage } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import type { WorkerId } from '@framemesh/protocol';
import { createBlenderRenderer } from './blender-renderer.ts';
import { createReferences } from './refs.ts';

// Live check of the adapter with a real Blender (through the worker's entry): skipped unless BLENDER_BIN is set.
const bin = process.env.BLENDER_BIN;
const entry = fileURLToPath(new URL('../../worker/src/render-cli.ts', import.meta.url));
const scenesDir = fileURLToPath(new URL('../../../scenes', import.meta.url));
const PRE = `0x${'11'.repeat(32)}` as Hex;
const NONCE = `0x${'22'.repeat(12)}` as Hex;

/** Bilinear upscale, the shape of the worker's `upscale` attack (a cheap frame stretched to the requested size). */
function upscale(img: RgbaImage, width: number, height: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const fx = Math.min(img.width - 1, (x + 0.5) * (img.width / width) - 0.5), fy = Math.min(img.height - 1, (y + 0.5) * (img.height / height) - 0.5);
      const x0 = Math.max(0, Math.floor(fx)), y0 = Math.max(0, Math.floor(fy)), x1 = Math.min(img.width - 1, x0 + 1), y1 = Math.min(img.height - 1, y0 + 1);
      const tx = Math.max(0, fx - x0), ty = Math.max(0, fy - y0);
      for (let c = 0; c < 4; c++) {
        const p = (xx: number, yy: number) => img.data[(yy * img.width + xx) * 4 + c]!;
        data[(y * width + x) * 4 + c] = (p(x0, y0) * (1 - tx) + p(x1, y0) * tx) * (1 - ty) + (p(x0, y1) * (1 - tx) + p(x1, y1) * tx) * ty;
      }
    }
  }
  return { width, height, data };
}

describe.skipIf(!bin)('the adapter with a real Blender', () => {
  const renderer = createBlenderRenderer({ entry, blenderBin: bin ?? '/unused', scenesDir, log: (m) => console.log(`adapter: ${m}`) });

  it.each(DEMO_SCENES.map((s) => [s.scene_id, s] as const))('%s: honest frame passes with the reference and tile made through the adapter; upscale is caught', async (_id, s) => {
    const k = 12;
    const seed = 7;
    const refs = createReferences({ renderer, jobs: () => ({ scene: s.scene_id, spp: s.spp, res: s.res, seed }) });
    const t0 = performance.now();
    await refs.prepare('live', k); // seed_k = job seed + k, so the frame below uses seed + k as well
    const prep = (performance.now() - t0) / 1000;
    const r = await refs.get('live', k);
    const fromB64 = (b: string) => new Uint8Array(Buffer.from(b, 'base64'));
    const frameReq = { scene: s.scene_id, k, seed: seed + k, samples: s.spp, width: s.res.width, height: s.res.height, denoise: false };
    const verdict = async (png: Uint8Array) => {
      const aad = 'live:12:node';
      const { ct } = await encryptFrame(png, aad, { key: PRE, nonce: NONCE });
      return verifyFrame({ ct, nonce: NONCE, aad, preimage: PRE, payment_hash: await sha256(hexToBytes(PRE)), ref_png: fromB64(r.ref_png), tile_png: fromB64(r.tile_png), x: r.x, y: r.y });
    };
    const honest = await verdict(await renderer.render(frameReq));
    const small = await decodePng(await renderer.render({ ...frameReq, samples: 4, width: Math.round(s.res.width / 3), height: Math.round(s.res.height / 3) }));
    const cheat = await verdict(await encodePng(upscale(small, s.res.width, s.res.height)));
    console.log(`LIVE ADAPTER ${s.scene_id}: honest ${honest.verdict} ssim=${honest.ssim?.toFixed(4)} tile=${honest.tile_score?.toFixed(4)}; upscale ${cheat.verdict} tile=${cheat.tile_score?.toFixed(4)}; prepare (ref+tile) ${prep.toFixed(2)} s; tile at ${r.x},${r.y}`);
    expect(honest.verdict).toBe('PASS');
    // as in the worker's own live test: a scene whose upscale is already caught by the SSIM gate answers SSIM_FAIL first
    expect(cheat.verdict).not.toBe('PASS');
    if (s.scene_id === 'neon-fiber-crystal') expect(cheat.verdict).toBe('TILE_FAIL');
  }, 180_000);
});

/**
 * Acceptance case. REAL: the HTTP server, the engine, the payment agent, the references module, the adapter, Blender,
 * and a worker process (`node apps/worker/src/main.ts`, started by path, nothing imported) rendering and encrypting
 * frames with Blender. FAKED: the Fiber network is the in-memory `FakeFnn` (no node, no chain); the worker's own node
 * is a small JSON-RPC shim over `FakeFnn` (only `node_info` and `new_invoice`, which is all the worker calls).
 */
describe.skipIf(!bin)('a job of 2 frames: real server and engine, FakeFnn payments, a real worker process with Blender', () => {
  it('reaches job_done', async () => {
    const W: WorkerId[] = ['w1', 'w2', 'w3'];
    const fake = new FakeFnn({ autoSettle: true });
    const artist = fake.addNode('artist');
    fake.addNode('hub', { fee_ppm: 50_000 });
    const nodes = Object.fromEntries(W.map((w) => [w, fake.addNode(w)])) as Record<WorkerId, ReturnType<FakeFnn['addNode']>>;
    fake.addChannel('artist', 'hub', { a: 10_000_000, b: 0 });
    for (const w of W) fake.addChannel('hub', w, { a: 10_000_000, b: 0 });
    const ids = Object.fromEntries(W.map((w) => [w, fake.nodeId(w)])) as Record<WorkerId, Hex>;

    // the worker's node: JSON-RPC over HTTP on loopback, backed by the fake w1
    const q = (n: number | null | undefined) => `0x${(n ?? 0).toString(16)}`;
    const shim = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', async () => {
        const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString()) as { id: unknown; method: string; params: Record<string, string>[] };
        const answer = (body: object) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
        try {
          if (method === 'node_info') {
            return answer({ result: { version: 'fake', pubkey: ids.w1, addresses: [], chain_hash: `0x${'00'.repeat(32)}`, tlc_fee_proportional_millionths: q(0), channel_count: q(1), peers_count: q(1) } });
          }
          if (method !== 'new_invoice') return answer({ error: { code: -32601, message: 'method not found' } });
          const p = params[0]!;
          const inv = await nodes.w1.new_invoice({ amount: Number(BigInt(p.amount!)), currency: 'Fibt', payment_preimage: p.payment_preimage as Hex, hash_algorithm: 'sha256', description: p.description });
          answer({
            result: {
              invoice_address: inv.invoice_address,
              invoice: { currency: 'Fibt', amount: q(inv.amount), signature: 'fake', data: { timestamp: q(inv.created_at_ms), payment_hash: inv.payment_hash, attrs: [{ description: inv.description }, { hash_algorithm: 'sha256' }, { payee_public_key: ids.w1 }] } },
            },
          });
        } catch (e) {
          answer({ error: { code: -32000, message: e instanceof Error ? e.message : 'error' } });
        }
      });
    });
    await new Promise<void>((r) => shim.listen(0, '127.0.0.1', () => r()));

    const logs: string[] = [];
    const blobs = createFrameBlobs();
    const specs = new Map<string, RefsJob>();
    const references = createReferences({ renderer: createBlenderRenderer({ entry, blenderBin: bin ?? '/unused', scenesDir }), jobs: (id) => specs.get(id) });
    const agent = createPaymentAgent({ fnn: artist, workerNodes: ids, blobs, refs: references, maxFeeShannons: 6_000, pollIntervalMs: 10, log: (m) => void logs.push(m) });
    const tokens = { w1: 'w1-live-token-aaaaaaaa', w2: 'w2-live-token-bbbbbbbb', w3: 'w3-live-token-cccccccc' };
    const api = createApiServer({ payments: agent, references, refs: references, blobs, tokens, workerNodes: ids, price: 100_000, maxFeeShannons: 6_000, jobCreated: (id, spec) => specs.set(id, spec), log: (m, e) => void logs.push(`${m} ${e instanceof Error ? e.message : (e ?? '')}`) });
    const { port } = await api.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;
    const workerEntry = fileURLToPath(new URL('../../worker/src/main.ts', import.meta.url));
    const worker = spawn(process.execPath, [workerEntry], {
      env: { PATH: '/usr/bin:/bin', WORKER_ID: 'w1', WORKER_TOKEN: tokens.w1, COORDINATOR_URL: base, FNN_W1_RPC: `http://127.0.0.1:${(shim.address() as AddressInfo).port}`, PRICE_PER_FRAME_SHANNONS: '100000', BLENDER_BIN: bin!, SCENES_DIR: scenesDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let workerLog = '';
    worker.stdout.on('data', (c: Buffer) => (workerLog += c));
    worker.stderr.on('data', (c: Buffer) => (workerLog += c));
    const exited = new Promise<void>((r) => worker.on('close', () => r()));
    try {
      const t0 = performance.now();
      const created = await fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 2 }) });
      expect(created.status).toBe(200);
      const { job_id } = (await created.json()) as { job_id: string };
      let info: { status: string; verified: number; verdicts: { verdict: string }[] } = { status: '', verified: 0, verdicts: [] };
      for (let i = 0; i < 300 && info.status !== 'done' && info.status !== 'failed'; i++) {
        await new Promise((r) => setTimeout(r, 200));
        info = (await (await fetch(`${base}/api/jobs/${job_id}`)).json()) as typeof info;
      }
      console.log(`LIVE JOB ${info.status} in ${((performance.now() - t0) / 1000).toFixed(1)} s; verified ${info.verified}; verdicts ${info.verdicts.map((v) => v.verdict).join(',')}`);
      expect(info.status, `${workerLog.slice(-600)}\n${logs.slice(-15).join('\n')}`).toBe('done');
      expect(info.verdicts.map((v) => v.verdict)).toEqual(['PASS', 'PASS']);
      const refs = await fetch(`${base}/api/jobs/${job_id}/refs/0`);
      expect(refs.status).toBe(200);
    } finally {
      worker.kill('SIGTERM');
      await exited;
      await api.close();
      agent.close();
      shim.closeAllConnections();
      shim.close();
    }
  }, 240_000);
});
