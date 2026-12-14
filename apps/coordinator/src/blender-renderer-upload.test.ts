import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePng } from '@framemesh/protocol';
import { createBlenderRenderer } from './blender-renderer.ts';
import { createReferences } from './refs.ts';
import type { RenderRequest } from './refs.ts';

// the adapter against a fake entry that records what it was given
let dir: string;
let entry: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fm-adapter-up-'));
  writeFileSync(join(dir, 'ok.png'), await encodePng({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(200).map((v, i) => (i % 4 === 3 ? 255 : v)) }));
  entry = join(dir, 'entry.ts');
  writeFileSync(entry, `import { readFileSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(dir)} + '/seen.json', JSON.stringify({ dir: process.env.SCENES_DIR, input: JSON.parse(readFileSync(0, 'utf8')) }));
process.stdout.write(readFileSync(${JSON.stringify(dir)} + '/ok.png'));
`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const req = (extra: Partial<RenderRequest>): RenderRequest => ({ scene: 'upload', k: 1, seed: 7, samples: 4, width: 8, height: 8, denoise: false, ...extra });
const make = () => createBlenderRenderer({ entry, blenderBin: '/opt/blender/blender', scenesDir: '/scenes', uploadDir: (id) => (id === 'jgood' ? '/uploads/jgood' : undefined), limitMs: 5000 });

describe('renderer, scene "upload"', () => {
  it('points the entry at the job directory and the fixed file name scene', async () => {
    await make().render(req({ job_id: 'jgood' }));
    const seen = JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8'));
    expect(seen.dir).toBe('/uploads/jgood');
    expect(seen.input.scene).toBe('scene');
  });

  it('fails without starting the entry when the job has no uploaded file or no job id', async () => {
    rmSync(join(dir, 'seen.json'), { force: true });
    await expect(make().render(req({ job_id: 'jother' }))).rejects.toThrow('render failed');
    await expect(make().render(req({}))).rejects.toThrow('render failed');
    expect(existsSync(join(dir, 'seen.json'))).toBe(false);
  });

  it('a demo scene still reads the demo directory', async () => {
    await make().render(req({ scene: 'neon-fiber-crystal' }));
    expect(JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8'))).toMatchObject({ dir: '/scenes', input: { scene: 'neon-fiber-crystal' } });
  });
});

describe('references of an uploaded scene', () => {
  it('ask the renderer for the job\'s own file (job_id travels with scene "upload" only)', async () => {
    const seen: RenderRequest[] = [];
    const renderer = { render: async (r: RenderRequest) => (seen.push(r), Promise.reject(new Error('stop'))) };
    const refs = createReferences({ renderer, jobs: (id) => ({ scene: id === 'jup' ? 'upload' : 'neon-fiber-crystal', spp: 4, res: { width: 256, height: 128 }, seed: 1 }) });
    await expect(refs.prepare('jup', 0)).rejects.toThrow('stop');
    await expect(refs.prepare('jdemo', 0)).rejects.toThrow('stop');
    expect(seen[0]).toMatchObject({ scene: 'upload', job_id: 'jup' });
    expect(seen[1]).not.toHaveProperty('job_id');
  });
});
