import { decodePng } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import { fakeRenderer } from './renderer.ts';
import type { RenderRequest } from './renderer.ts';
import { produceFrame } from './rogue.ts';

const req: RenderRequest = { job_id: 'j', k: 0, seed_k: 3, spp: 64, res: { width: 64, height: 48 }, scene: 'neon-fiber-crystal' };
const seen: RenderRequest[] = [];
const render = (r: RenderRequest): Promise<Uint8Array> => {
  seen.push(r);
  return fakeRenderer.render(r, new AbortController().signal);
};

describe('produceFrame', () => {
  it('honest: the renderer output as is', async () => {
    const out = await produceFrame(null, req, render);
    expect(out.wrongKey).toBe(false);
    expect(Buffer.from(out.png)).toEqual(Buffer.from(await render(req)));
  });
  it('wrong_key: honest PNG, flagged', async () => {
    expect((await produceFrame('wrong_key', req, render)).wrongKey).toBe(true);
  });
  it('garbage: a PNG of the requested size that is not the render', async () => {
    const out = await produceFrame('garbage', req, render);
    const img = await decodePng(out.png);
    expect([img.width, img.height]).toEqual([64, 48]);
    expect(Buffer.from(out.png)).not.toEqual(Buffer.from(await render(req)));
  });
  it('upscale: renders at 1/8 size with 4 spp, returns the full size', async () => {
    seen.length = 0;
    const out = await produceFrame('upscale', req, render);
    expect(seen).toEqual([{ ...req, res: { width: 8, height: 6 }, spp: 4 }]);
    const img = await decodePng(out.png);
    expect([img.width, img.height]).toEqual([64, 48]);
  });
});
