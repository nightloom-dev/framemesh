import type { DemoSceneId, Resolution, RogueMode, Shannons, Thresholds, WorkerId } from './types.ts';

export interface DemoScene {
  scene_id: DemoSceneId;
  title: string;
  /** animation frames in the scene */
  frames: number;
  res: Resolution;
  spp: number;
}

// res/spp/frames are measured (1.5–3 s per frame on CPU, SPEC §8.4), see docs/modules/scenes.md; only the values may change.
export const DEMO_SCENES: readonly DemoScene[] = [
  { scene_id: 'neon-fiber-crystal', title: 'Neon Fiber Crystal', frames: 48, res: { width: 384, height: 216 }, spp: 12 },
  { scene_id: 'architectural-loft', title: 'Architectural Loft', frames: 48, res: { width: 384, height: 216 }, spp: 11 },
  { scene_id: 'low-poly-cyber-rover', title: 'Low-Poly Cyber Rover', frames: 48, res: { width: 384, height: 216 }, spp: 20 },
];

/** Default demo job (SPEC §6.4). */
export const DEFAULT_JOB_FRAMES = 24;
/** 0,15 CKB (SPEC §10.4). */
export const DEFAULT_PRICE_PER_FRAME: Shannons = 15_000_000;

/** Reference render: width 128, height from the frame aspect ratio (128×72 for 16:9), 16 spp + OIDN denoise for the reference render only (docs/modules/scenes.md, "Verifier calibration"). */
export const REF_WIDTH = 128;
export const REF_SPP = 16;
export const TILE_SIZE = 64;
/** Frame pixel cap (1080p): a larger PNG is rejected by IHDR before inflation (memory for an untrusted frame). */
export const MAX_FRAME_PIXELS = 1920 * 1080;

/** Default thresholds (SPEC §5.1); calibrated on a recording (N11). The server can override them via env. */
export const DEFAULT_THRESHOLDS: Thresholds = { ssim_min: 0.75, tile_ssim_min: 0.95, laplace_ratio_min: 0.5 };

export const WORKER_IDS: readonly WorkerId[] = ['w1', 'w2', 'w3'];
export const ROGUE_MODES: readonly RogueMode[] = ['wrong_key', 'garbage', 'upscale'];
/** Job id and Replay recording name (no g flag, so .test keeps no state). */
export const JOB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Size cap for an uploaded .blend (SPEC). */
export const MAX_BLEND_BYTES = 25 * 1024 * 1024;
/** Frame side cap: a PNG with a longer side is rejected by IHDR. */
export const MAX_FRAME_SIDE = 8192;
