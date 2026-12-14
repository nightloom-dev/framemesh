import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodePng } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import { createBlenderRenderer } from './blender.ts';

// Live check with a real Blender: skipped unless BLENDER_BIN is set (CI has none).
const bin = process.env.BLENDER_BIN;

/** Chunk types of a PNG in file order. */
function chunks(p: Uint8Array): string[] {
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const out: string[] = [];
  for (let pos = 8; pos + 12 <= p.length; pos += 12 + v.getUint32(pos)) out.push(Buffer.from(p.subarray(pos + 4, pos + 8)).toString('latin1'));
  return out;
}

describe.skipIf(!bin)('real Blender: opaque RGB frames', () => {
  it.each([
    ['transparent film, RGBA, 8 bit', "r.film_transparent=True;i.color_mode='RGBA';i.color_depth='8'"],
    ['transparent film, RGBA, 16 bit', "r.film_transparent=True;i.color_mode='RGBA';i.color_depth='16'"],
    // not PNG at all: 8 bit is not a valid depth for EXR, so this case fails unless the format is forced first
    ['transparent film, OPEN_EXR, RGBA, 32 bit', "r.film_transparent=True;i.file_format='OPEN_EXR';i.color_mode='RGBA';i.color_depth='32'"],
  ])('an uploaded scene with %s gives an 8-bit RGB PNG with IHDR, IDAT, IEND only', async (_name, set) => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-live-opaque-'));
    try {
      const blend = join(dir, 'alpha.blend');
      const py = `import bpy;s=bpy.context.scene;r=s.render;i=r.image_settings;i.file_format='PNG';${set};bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blend)})`;
      expect(spawnSync(bin!, ['-b', '--factory-startup', '--python-expr', py], { stdio: 'ignore', timeout: 60_000 }).status).toBe(0);
      const fetchScene = (async () => new Response(readFileSync(blend))) as unknown as typeof fetch;
      const r = createBlenderRenderer({ bin: bin!, scenesDir: dir, coordinatorUrl: 'http://127.0.0.1:1', token: 'x', jobsRoot: join(dir, 'jobs'), fetch: fetchScene });
      const out = await r.render({ job_id: 'live', k: 0, seed_k: 7, spp: 2, res: { width: 32, height: 32 }, scene: 'upload' }, new AbortController().signal);
      const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
      expect([dv.getUint8(24), dv.getUint8(25)]).toEqual([8, 2]); // bit depth 8, colour type 2 (RGB, no alpha)
      expect([...new Set(chunks(out))].sort()).toEqual(['IDAT', 'IEND', 'IHDR']);
      const img = await decodePng(out);
      expect(img.width).toBe(32);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
