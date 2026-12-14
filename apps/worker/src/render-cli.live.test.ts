import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEMO_SCENES, TILE_SIZE, hexToBytes, sha256, verifyFrame } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { createBlenderRenderer } from './blender.ts';
import { produceFrame, sealFrame } from './rogue.ts';

// Live check of the single-render entry with a real Blender: skipped unless BLENDER_BIN is set (CI has none).
const bin = process.env.BLENDER_BIN;
const scenesDir = new URL('../../../scenes', import.meta.url).pathname;
const CLI = new URL('./render-cli.ts', import.meta.url).pathname;

/**
 * SHA-256 of the worker's honest frame (k=12, seed 7, demo spp and size), re-recorded with framemesh-hez.19 (opaque 8-bit RGB
 * output; before it the demo frames were RGBA with full alpha, same pixels).
 */
const BASELINE: Record<string, string> = {
  'neon-fiber-crystal': '2d45f2ec8fc27ff173baea90ea7a413302c01e1f6763c973b39b24624ac01d45',
  'architectural-loft': 'c75edd2e612debdba3844ff42b3e92dd048929c314ed805fd807d9f11495d2f9',
  'low-poly-cyber-rover': 'e42d960c20ad9fdb23210bd2fd4c3d75cb6b00c7141fd19fcb1d69582793606e',
};

/** The caller's side of ADR-0006, in short: stdin request, PNG from stdout. */
function enter(request: object): Promise<{ png: Uint8Array; secs: number }> {
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [CLI], { env: { PATH: '/usr/bin:/bin', BLENDER_BIN: bin!, SCENES_DIR: scenesDir }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (c: Buffer) => out.push(c));
    p.stderr.on('data', (c: Buffer) => (err += c));
    p.on('close', (code) => (code === 0 ? resolve({ png: new Uint8Array(Buffer.concat(out)), secs: (performance.now() - t0) / 1000 }) : reject(new Error(`entry exit ${code}: ${err}`))));
    p.stdin.end(JSON.stringify(request));
  });
}

/** Same arithmetic as `tileBorder` in the coordinator (docs/modules/scenes.md). */
const border = (x: number, y: number, w: number, h: number) => ({
  min_x: (x + 0.5) / w, max_x: (x + TILE_SIZE + 0.5) / w, min_y: (h - y - TILE_SIZE + 0.5) / h, max_y: (h - y + 0.5) / h,
});

describe.skipIf(!bin)('render entry with a real Blender', () => {
  const root = join(tmpdir(), `fm-cli-live-${process.pid}`);
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const renderer = createBlenderRenderer({ bin: bin!, scenesDir, coordinatorUrl: 'http://127.0.0.1:1', token: 'x', jobsRoot: root });
  const vecs = JSON.parse(readFileSync(new URL('../../../packages/protocol/test/vectors/vectors.json', import.meta.url), 'utf8')) as
    { name: string; scene: string; k: number; x: number; y: number }[];
  const PRE = `0x${'11'.repeat(32)}` as Hex;
  const NONCE = `0x${'22'.repeat(12)}` as Hex;

  it.each(DEMO_SCENES.map((s) => [s.scene_id, s] as const))('%s: honest frame bytes unchanged; reference and tile from the entry verify it', async (_id, s) => {
    const sig = new AbortController().signal;
    const baseline = await renderer.render({ job_id: 'live', k: 12, seed_k: 7, spp: s.spp, res: s.res, scene: s.scene_id }, sig);
    expect(createHash('sha256').update(baseline).digest('hex')).toBe(BASELINE[s.scene_id]);

    const v = vecs.find((x) => x.scene === s.scene_id && x.name.endsWith('honest'))!;
    const { k, x, y } = v;
    const common = { scene: s.scene_id, k, seed: 7 };
    const ref = await enter({ ...common, samples: 16, width: 128, height: 72, denoise: true });
    const tile = await enter({ ...common, samples: s.spp, width: s.res.width, height: s.res.height, denoise: false, border: border(x, y, s.res.width, s.res.height) });
    const plain = await enter({ ...common, samples: 16, width: 128, height: 72, denoise: false });
    expect(Buffer.compare(Buffer.from(ref.png), Buffer.from(plain.png))).not.toBe(0); // denoise reaches Blender
    const frameReq = { job_id: 'live', k, seed_k: 7, spp: s.spp, res: s.res, scene: s.scene_id };

    const verdict = async (mode: 'upscale' | null) => {
      const out = await produceFrame(mode, frameReq, (r) => renderer.render(r, sig));
      const aad = 'live:0:node';
      const { ct } = await sealFrame(out, aad, PRE, NONCE);
      return verifyFrame({ ct, nonce: NONCE, aad, preimage: PRE, payment_hash: await sha256(hexToBytes(PRE)), ref_png: ref.png, tile_png: tile.png, x, y });
    };
    const honest = await verdict(null);
    const cheat = await verdict('upscale');
    console.log(`LIVE CLI ${s.scene_id} k=${k}: honest ${honest.verdict} ssim=${honest.ssim?.toFixed(4)} tile=${honest.tile_score?.toFixed(4)}; upscale ${cheat.verdict} tile=${cheat.tile_score?.toFixed(4)}; ref ${ref.secs.toFixed(2)} s, tile ${tile.secs.toFixed(2)} s`);
    expect(honest.verdict).toBe('PASS');
    expect(cheat.verdict).not.toBe('PASS');
    if (s.scene_id === 'neon-fiber-crystal') expect(cheat.verdict).toBe('TILE_FAIL');
  }, 180_000);
});
