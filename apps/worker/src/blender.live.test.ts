import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEMO_SCENES, REF_SPP, REF_WIDTH, TILE_SIZE, decodePng, encodePng, encryptFrame, hexToBytes, sha256, verifyFrame } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { buildBlenderArgs, createBlenderRenderer } from './blender.ts';
import { stripPng } from './png.ts';
import { produceFrame, sealFrame } from './rogue.ts';

// Live check with a real Blender: skipped unless BLENDER_BIN is set (CI has none).
const bin = process.env.BLENDER_BIN;
const scenesDir = new URL('../../../scenes', import.meta.url).pathname;

/** Reference as the coordinator renders it: 128 wide, 16 spp, denoiser on (coordinator-side work, done here only to check). */
function renderRef(s: (typeof DEMO_SCENES)[number], k: number): Uint8Array {
  const refDir = mkdtempSync(join(tmpdir(), 'fm-live-ref-'));
  try {
    const refRes = { width: REF_WIDTH, height: Math.round((REF_WIDTH * s.res.height) / s.res.width) };
    const args = buildBlenderArgs({ scenePath: join(scenesDir, `${s.scene_id}.blend`), outPrefix: join(refDir, 'r'), k, seed: 7, spp: REF_SPP, res: refRes })
      .map((x) => x.replace('c.use_denoising=False', 'c.use_denoising=True'));
    expect(spawnSync(bin!, args, { cwd: refDir, stdio: 'ignore', timeout: 60_000 }).status).toBe(0);
    return stripPng(readFileSync(join(refDir, `r_${String(1 + k).padStart(4, '0')}.png`))).stripped; // as the product does: raw Blender PNGs carry chunks decodePng refuses
  } finally {
    rmSync(refDir, { recursive: true, force: true });
  }
}

describe.skipIf(!bin)('real Blender', () => {
  const root = join(tmpdir(), `fm-live-${process.pid}`);
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const renderer = createBlenderRenderer({ bin: bin!, scenesDir, coordinatorUrl: 'http://127.0.0.1:1', token: 'x', jobsRoot: root });

  it.each(DEMO_SCENES.map((s) => [s.scene_id, s] as const))('%s: size, determinism, verification against a reference', async (_id, s) => {
    const k = 12;
    const req = { job_id: 'live', k, seed_k: 7, spp: s.spp, res: s.res, scene: s.scene_id };
    const t0 = performance.now();
    const a = await renderer.render(req, new AbortController().signal);
    const secs = (performance.now() - t0) / 1000;
    const b = await renderer.render(req, new AbortController().signal);
    const img = await decodePng(a);
    expect([img.width, img.height]).toEqual([s.res.width, s.res.height]);
    const same = Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

    const ref = renderRef(s, k);

    // Tile: a crop of the frame itself (the border render of the tile belongs to the coordinator).
    const [x, y] = [160, 100];
    const tile = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
    for (let r = 0; r < TILE_SIZE; r++) tile.set(img.data.subarray(((y + r) * img.width + x) * 4, ((y + r) * img.width + x + TILE_SIZE) * 4), r * TILE_SIZE * 4);
    const { verifyFrame } = await import('@framemesh/protocol');
    const enc = await encryptFrame(a, 'live:12:node');
    const v = await verifyFrame({
      ct: enc.ct, nonce: enc.nonce, aad: 'live:12:node', preimage: enc.key, payment_hash: await sha256(Buffer.from(enc.key.slice(2), 'hex')),
      ref_png: ref, tile_png: await encodePng({ width: TILE_SIZE, height: TILE_SIZE, data: tile }), x, y,
    });
    console.log(`LIVE ${s.scene_id}: ${secs.toFixed(2)} s, same bytes twice: ${same}, verdict ${v.verdict}, ssim ${v.ssim}`);
    expect(same).toBe(true);
    expect(v.verdict).toBe('PASS');
  }, 120_000);

  // The real upscale cheat (real 4 spp render at 1/3 size + the worker's own upscale) against the contract's verifyFrame.
  // First index: the one the protocol vectors were recorded at (their ref, tile and tile position). Second index: another
  // k, with a reference and an honest tile rendered here the way the coordinator would. Neither may PASS.
  const vecs = JSON.parse(readFileSync(new URL('../../../packages/protocol/test/vectors/vectors.json', import.meta.url), 'utf8')) as
    { name: string; scene: string; k: number; ref: string; tile: string; x: number; y: number }[];
  const vecDir = new URL('../../../packages/protocol/test/vectors/', import.meta.url);
  const PRE = `0x${'11'.repeat(32)}` as Hex;
  const cases = DEMO_SCENES.flatMap((s) => {
    const v = vecs.find((x) => x.scene === s.scene_id && x.name.endsWith('honest'))!;
    return [[s.scene_id, v.k, 'vector'], [s.scene_id, v.k < 24 ? v.k + 7 : v.k - 7, 'own']] as const;
  });
  it.each(cases)('upscale cheat is not a PASS: %s k=%i (%s reference)', async (id, k, source) => {
    const s = DEMO_SCENES.find((d) => d.scene_id === id)!;
    const sig = new AbortController().signal;
    const frameReq = { job_id: 'live', k, seed_k: 7, spp: s.spp, res: s.res, scene: s.scene_id };
    const v = vecs.find((x) => x.scene === s.scene_id && x.name.endsWith('honest'))!;
    const { x, y } = v;
    let ref: Uint8Array, tile: Uint8Array;
    if (source === 'vector') {
      ref = new Uint8Array(readFileSync(new URL(v.ref, vecDir)));
      tile = new Uint8Array(readFileSync(new URL(v.tile, vecDir)));
    } else {
      ref = renderRef(s, k);
      const honest = await decodePng(await renderer.render(frameReq, sig));
      const t = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
      for (let r = 0; r < TILE_SIZE; r++) t.set(honest.data.subarray(((y + r) * honest.width + x) * 4, ((y + r) * honest.width + x + TILE_SIZE) * 4), r * TILE_SIZE * 4);
      tile = await encodePng({ width: TILE_SIZE, height: TILE_SIZE, data: t });
    }
    const out = await produceFrame('upscale', frameReq, (r) => renderer.render(r, sig));
    const aad = 'live:0:node';
    const nonce = `0x${'22'.repeat(12)}` as Hex;
    const { ct } = await sealFrame(out, aad, PRE, nonce);
    const r = await verifyFrame({ ct, nonce, aad, preimage: PRE, payment_hash: await sha256(hexToBytes(PRE)), ref_png: ref, tile_png: tile, x, y });
    console.log(`LIVE UPSCALE ${s.scene_id} k=${k} (${source}): ${r.verdict} ssim=${r.ssim?.toFixed(4)} tile=${r.tile_score?.toFixed(4)} laplace=${r.laplace_ratio?.toFixed(4)}`);
    expect(['SSIM_FAIL', 'TILE_FAIL']).toContain(r.verdict);
  }, 180_000);

  it('renders the frame at start + k when the scene start frame is not 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-live-moved-'));
    try {
      const id = 'neon-fiber-crystal';
      const s = DEMO_SCENES[0]!;
      const moved = join(dir, `${id}.blend`);
      const py = `import bpy;s=bpy.context.scene;s.frame_start=11;s.frame_end=58;bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(moved)})`;
      expect(spawnSync(bin!, ['-b', join(scenesDir, `${id}.blend`), '--python-expr', py], { stdio: 'ignore', timeout: 60_000 }).status).toBe(0);
      const mk = (scenes: string) => createBlenderRenderer({ bin: bin!, scenesDir: scenes, coordinatorUrl: 'http://127.0.0.1:1', token: 'x', jobsRoot: root });
      const base = { job_id: 'live', seed_k: 7, spp: s.spp, res: s.res, scene: s.scene_id } as const;
      const a = await mk(dir).render({ ...base, k: 12 }, new AbortController().signal); // start 11 + 12 = frame 23
      const b = await mk(scenesDir).render({ ...base, k: 22 }, new AbortController().signal); // start 1 + 22 = frame 23
      expect(Buffer.compare(Buffer.from(a), Buffer.from(b))).toBe(0);
      const c = await mk(scenesDir).render({ ...base, k: 12 }, new AbortController().signal); // frame 13: a different frame
      expect(Buffer.compare(Buffer.from(a), Buffer.from(c))).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('an uploaded scene with use_file_extension turned off still gives the frame', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-live-ext-'));
    try {
      const s = DEMO_SCENES[0]!;
      const noExt = join(dir, 'noext.blend');
      const py = `import bpy;bpy.context.scene.render.use_file_extension=False;bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(noExt)})`;
      expect(spawnSync(bin!, ['-b', join(scenesDir, `${s.scene_id}.blend`), '--python-expr', py], { stdio: 'ignore', timeout: 60_000 }).status).toBe(0);
      const fetchScene = (async () => new Response(readFileSync(noExt))) as unknown as typeof fetch;
      const r = createBlenderRenderer({ bin: bin!, scenesDir, coordinatorUrl: 'http://127.0.0.1:1', token: 'x', jobsRoot: root, fetch: fetchScene });
      const out = await r.render({ job_id: 'live', k: 3, seed_k: 7, spp: 2, res: { width: 64, height: 36 }, scene: 'upload' }, new AbortController().signal);
      expect((await decodePng(out)).width).toBe(64);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
