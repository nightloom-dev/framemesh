import { encodePng } from '@framemesh/protocol';
import type { AssignMessage } from '@framemesh/protocol';

export type RenderRequest = Pick<AssignMessage, 'job_id' | 'k' | 'seed_k' | 'spp' | 'res' | 'scene'>;

/** Renders one frame to PNG bytes. Must stop and reject when `signal` aborts. */
export interface Renderer {
  render(req: RenderRequest, signal: AbortSignal): Promise<Uint8Array>;
}

/** Stand-in until the Blender runner lands: a deterministic gradient at the requested resolution. */
export const fakeRenderer: Renderer = {
  async render({ res, seed_k }, signal) {
    signal.throwIfAborted();
    const data = new Uint8ClampedArray(res.width * res.height * 4);
    for (let y = 0; y < res.height; y++) {
      for (let x = 0; x < res.width; x++) {
        const i = (y * res.width + x) * 4;
        data[i] = (x * 255) / res.width;
        data[i + 1] = (y * 255) / res.height;
        data[i + 2] = seed_k & 255;
        data[i + 3] = 255;
      }
    }
    return encodePng({ width: res.width, height: res.height, data });
  },
};
