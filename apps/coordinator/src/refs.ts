import { randomInt } from 'node:crypto';
import { MAX_FRAME_PIXELS, REF_SPP, REF_WIDTH, TILE_SIZE, decodePng, toBase64 } from '@framemesh/protocol';
import type { DemoSceneId, FrameRefs, Resolution, RgbaImage } from '@framemesh/protocol';
import type { FrameReferences } from './payments.ts';

/** Blender border as fractions of the frame, counted from the bottom-left corner. */
export interface Border {
  min_x: number;
  max_x: number;
  min_y: number;
  max_y: number;
}

/** Everything one Blender run needs; the worker's render expression (docs/modules/worker-blender.md) is built from the same fields. */
export interface RenderRequest {
  scene: DemoSceneId | 'upload';
  /** frame index counted from the scene's start frame (`-f +k`) */
  k: number;
  /** seed of this frame: job seed + k */
  seed: number;
  samples: number;
  width: number;
  height: number;
  /** OpenImageDenoise on (reference only); adaptive sampling is always off */
  denoise: boolean;
  /** render only this rectangle and crop to it (tile only) */
  border?: Border;
  /** set only for scene 'upload': whose uploaded file to render */
  job_id?: string;
}

export interface SceneRenderer {
  /** PNG bytes; rejects when the run fails */
  render(request: RenderRequest, signal?: AbortSignal): Promise<Uint8Array>;
}

/** What `createReferences` needs to know about a job. */
export interface RefsJob {
  scene: DemoSceneId | 'upload';
  spp: number;
  res: Resolution;
  seed: number;
}

export interface ReferencesOptions {
  renderer: SceneRenderer;
  /** `undefined` = unknown job */
  jobs: (job_id: string) => RefsJob | undefined;
  /** the largest custom resolution the server accepts (CUSTOM_MAX_RES); checked at creation */
  customMaxRes?: Resolution;
  /** random integer in [0, max); default crypto.randomInt, injectable for tests */
  randomInt?: (max: number) => number;
}

export interface References extends FrameReferences {
  /** a new attempt for frame k: renders the reference and the secret tile; rejects (and keeps nothing new) on any failure */
  prepare(job_id: string, k: number): Promise<void>;
  /** stop the renders of a job (cancelled or ended): queued ones never start, a running one is stopped; their preparations return quietly. Material already prepared stays readable. */
  abort(job_id: string): void;
  /** drop all material of a finished job */
  forget(job_id: string): void;
}

/** Reference height: same proportion as the frame, width REF_WIDTH (SPEC 5.1); 128x72 for 16:9. */
export function refSize(res: Resolution): Resolution {
  return { width: REF_WIDTH, height: Math.max(1, Math.round((REF_WIDTH * res.height) / res.width)) };
}

/** Blender border for the tile at (x, y) from the top-left; half-pixel shift per docs/modules/scenes.md. */
export function tileBorder(x: number, y: number, w: number, h: number): Border {
  return {
    min_x: (x + 0.5) / w,
    max_x: (x + TILE_SIZE + 0.5) / w,
    min_y: (h - y - TILE_SIZE + 0.5) / h,
    max_y: (h - y + 0.5) / h,
  };
}

/** Variance of 8-bit luminance below which a reference area counts as flat (to be calibrated, SPEC 4.1). */
export const TILE_VARIANCE_MIN = 16;
/** The contract decoder's side limit (MAX_SIDE in packages/protocol/src/png.ts, not exported): a larger frame could not be verified. */
const MAX_SIDE = 8192;
/** Candidate tile positions looked at before the most textured one is taken. */
export const TILE_CANDIDATES = 32;

/** Decode with the contract's own decoder (the one verifyFrame uses): a PNG it cannot read, or of another size, is refused. */
async function decodeChecked(png: Uint8Array, want: Resolution, what: string): Promise<RgbaImage> {
  const img = await decodePng(png).catch((e: unknown) => {
    throw new Error(`${what}: renderer output is not a usable PNG (${e instanceof Error ? e.message : 'decode failed'})`);
  });
  if (img.width !== want.width || img.height !== want.height) {
    throw new Error(`${what}: rendered ${img.width}x${img.height}, expected ${want.width}x${want.height}`);
  }
  return img;
}

/** Variance of 8-bit luminance (BT.601) of the reference pixels under the tile at (x, y) of a w x h frame. */
function tileVariance(ref: RgbaImage, x: number, y: number, w: number, h: number): number {
  const x0 = Math.floor((x * ref.width) / w);
  const x1 = Math.max(Math.ceil(((x + TILE_SIZE) * ref.width) / w), x0 + 1);
  const y0 = Math.floor((y * ref.height) / h);
  const y1 = Math.max(Math.ceil(((y + TILE_SIZE) * ref.height) / h), y0 + 1);
  let sum = 0, sq = 0, n = 0;
  for (let j = y0; j < y1; j++) {
    for (let i = x0; i < x1; i++) {
      const o = (j * ref.width + i) * 4;
      const l = Math.round(0.299 * ref.data[o]! + 0.587 * ref.data[o + 1]! + 0.114 * ref.data[o + 2]!);
      sum += l;
      sq += l * l;
      n++;
    }
  }
  return sq / n - (sum / n) ** 2;
}

interface Frame {
  /** attempts started for this frame; also their ordinal */
  started: number;
  /** ordinal of the attempt whose material is `current` */
  committed: number;
  /** "x,y" of every attempt's tile, so a re-assigned frame never gets the same tile twice */
  used: Set<string>;
  current?: FrameRefs;
}

export function createReferences(o: ReferencesOptions): References {
  const { renderer } = o;
  const rand = o.randomInt ?? ((max: number) => randomInt(max));
  if (o.customMaxRes && o.customMaxRes.width * o.customMaxRes.height > MAX_FRAME_PIXELS) {
    throw new Error(`CUSTOM_MAX_RES ${o.customMaxRes.width}x${o.customMaxRes.height} exceeds MAX_FRAME_PIXELS ${MAX_FRAME_PIXELS}`);
  }
  const frames = new Map<string, Frame>();
  /** one signal per job: aborted when the job is cancelled or ends, and by forget */
  const stops = new Map<string, AbortController>();
  const stopOf = (job_id: string) => stops.get(job_id) ?? stops.set(job_id, new AbortController()).get(job_id)!;
  const key = (job_id: string, k: number) => `${job_id}\u0000${k}`;

  return {
    async prepare(job_id, k) {
      const job = o.jobs(job_id);
      if (!job) throw new Error(`references: unknown job ${job_id}`);
      const { width: w, height: h } = job.res;
      // verifyFrame answers SSIM_FAIL for a frame smaller than the reference, which would ban an honest worker
      if (w < REF_WIDTH || h < TILE_SIZE) throw new Error(`references: frame ${w}x${h} is below the minimum ${REF_WIDTH}x${TILE_SIZE}`);
      if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_FRAME_PIXELS) {
        throw new Error(`references: frame ${w}x${h} is above the maximum (side ${MAX_SIDE}, ${MAX_FRAME_PIXELS} pixels)`);
      }
      const nx = w - TILE_SIZE + 1;
      const ny = h - TILE_SIZE + 1;
      const signal = stopOf(job_id).signal;
      if (signal.aborted) return; // the job is over: nothing to prepare, nothing to report
      const f = frames.get(key(job_id, k)) ?? { started: 0, committed: 0, used: new Set<string>() };
      frames.set(key(job_id, k), f);
      if (f.used.size >= nx * ny) throw new Error(`references: no unused tile position left for frame ${k}`);

      // The ordinal is taken now, in the order the attempts start: a slower older attempt (an abandoned slot's) never
      // replaces what a later one committed, so a repeated read after a PASS returns the tile the paid attempt had.
      const attempt = ++f.started;
      const seed = job.seed + k;
      const refSz = refSize(job.res);
      // an aborted render ends the preparation quietly (the engine drops the result of a stopped job)
      const quiet = (e: unknown): never | undefined => {
        if (signal.aborted) return undefined;
        throw e;
      };
      const refPng = await renderer.render({ scene: job.scene, ...(job.scene === 'upload' ? { job_id } : {}), k, seed, samples: REF_SPP, width: refSz.width, height: refSz.height, denoise: true }, signal).catch(quiet);
      if (!refPng || signal.aborted) return;
      const ref = await decodeChecked(refPng, refSz, 'reference');

      // an overlapping attempt may have taken the last free position during the render
      if (f.used.size >= nx * ny) throw new Error(`references: no unused tile position left for frame ${k}`);
      // Choice and reservation in one synchronous step: overlapping attempts never share a tile.
      // The first candidate on a textured area wins; otherwise the most textured of the candidates drawn.
      const want = Math.min(TILE_CANDIDATES, nx * ny - f.used.size);
      const seen = new Set<string>();
      let best: { x: number; y: number; v: number } | undefined;
      for (let n = 0, tries = 0; n < want; ) {
        const x = rand(nx);
        const y = rand(ny);
        if (f.used.has(`${x},${y}`) || seen.has(`${x},${y}`)) {
          if (++tries >= 10_000) throw new Error(`references: could not draw an unused tile position for frame ${k}`);
          continue;
        }
        seen.add(`${x},${y}`);
        n++;
        const v = tileVariance(ref, x, y, w, h);
        if (!best || v > best.v) best = { x, y, v };
        if (v >= TILE_VARIANCE_MIN) break;
      }
      const { x, y } = best as { x: number; y: number };
      f.used.add(`${x},${y}`);

      if (signal.aborted) return;
      const tilePng = await renderer.render({
        scene: job.scene,
        ...(job.scene === 'upload' ? { job_id } : {}),
        k,
        seed,
        samples: job.spp,
        width: w,
        height: h,
        denoise: false,
        border: tileBorder(x, y, w, h),
      }, signal).catch(quiet);
      if (!tilePng || signal.aborted) return;
      await decodeChecked(tilePng, { width: TILE_SIZE, height: TILE_SIZE }, 'tile');
      // the attempt started last wins; a slower older one must not replace it
      if (attempt > f.committed) {
        f.committed = attempt;
        f.current = { k, x, y, ref_png: toBase64(refPng), tile_png: toBase64(tilePng) };
      }
    },

    // no await before the read: the HTTP layer snapshots this at frame_paid
    async get(job_id, k) {
      const cur = frames.get(key(job_id, k))?.current;
      if (!cur) throw new Error(`references: nothing prepared for ${job_id} frame ${k}`);
      return cur;
    },

    abort(job_id) {
      stopOf(job_id).abort();
    },

    forget(job_id) {
      stops.get(job_id)?.abort();
      stops.delete(job_id);
      for (const id of [...frames.keys()]) if (id.startsWith(`${job_id}\u0000`)) frames.delete(id);
    },
  };
}
