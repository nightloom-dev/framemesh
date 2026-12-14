import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hexToBytes, sha256, verifyFrame } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import { renderFile } from './blender.ts';
import type { RunState } from './blender.ts';
import { sealFrame } from './rogue.ts';

// Live check with a real Blender: skipped unless BLENDER_BIN is set (CI has none).
const bin = process.env.BLENDER_BIN;

const FRAME = 192; // the reference is 128 px wide, so pixel-size effects differ between the three renders
const TILE = 64;
const XY = 64;
// Tile border, same arithmetic as `tileBorder` (docs/modules/scenes.md).
const border = { min_x: (XY + 0.5) / FRAME, max_x: (XY + TILE + 0.5) / FRAME, min_y: (FRAME - XY - TILE + 0.5) / FRAME, max_y: (FRAME - XY + 0.5) / FRAME };

const SHIFT = "s.use_nodes=True;t=s.node_tree;t.nodes.clear();a=t.nodes.new('CompositorNodeRLayers');b=t.nodes.new('CompositorNodeTranslate');b.inputs[1].default_value=30;b.inputs[2].default_value=20;o=t.nodes.new('CompositorNodeComposite');t.links.new(a.outputs[0],b.inputs[0]);t.links.new(b.outputs[0],o.inputs[0])";

describe.skipIf(!bin)('real Blender: uploaded scene settings that must not break an honest frame', () => {
  it.each([
    ['control, nothing special', 'pass'],
    ['metadata stamp on', 'r.use_stamp=True'],
    ['a tiny Cycles time limit', 's.cycles.time_limit=0.02'],
    ['both', 'r.use_stamp=True;s.cycles.time_limit=0.02'],
    ['a compositor node with an offset in pixels and a sequencer', SHIFT + ';r.use_sequencer=True'],
  ])('%s: frame passes the reference check and the tile check', async (_name, set) => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-live-honest-'));
    try {
      const blend = join(dir, 'scene.blend');
      const py = `import bpy;s=bpy.context.scene;r=s.render;s.render.engine='CYCLES';${set};bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blend)})`;
      expect(spawnSync(bin!, ['-b', '--factory-startup', '--python-expr', py], { stdio: 'ignore', timeout: 60_000 }).status).toBe(0);
      const sig = new AbortController().signal;
      let n = 0;
      const go = (o: { spp: number; res: { width: number; height: number }; denoise?: boolean; border?: typeof border }) => {
        const d = join(dir, `r${n++}`);
        spawnSync('mkdir', [d]);
        const state: RunState = { exited: null, wasKilled: () => false };
        return renderFile({ bin: bin!, timeoutMs: 60_000 }, { scenePath: blend, dir: d, k: 0, seed: 7, ...o }, sig, state);
      };
      const frame = await go({ spp: 8, res: { width: FRAME, height: FRAME } });
      const ref = await go({ spp: 16, res: { width: 128, height: 128 }, denoise: true });
      const tile = await go({ spp: 8, res: { width: FRAME, height: FRAME }, border });
      const PRE = `0x${'11'.repeat(32)}` as Hex;
      const NONCE = `0x${'22'.repeat(12)}` as Hex;
      const { ct } = await sealFrame({ png: frame, wrongKey: false }, 'live:0:node', PRE, NONCE);
      const v = await verifyFrame({ ct, nonce: NONCE, aad: 'live:0:node', preimage: PRE, payment_hash: await sha256(hexToBytes(PRE)), ref_png: ref, tile_png: tile, x: XY, y: XY });
      console.log(`LIVE HONEST ${_name}: ${v.verdict} ssim=${v.ssim?.toFixed(4)} tile=${v.tile_score?.toFixed(4)}`);
      expect(v.verdict).toBe('PASS');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
