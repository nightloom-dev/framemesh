import type { DemoSceneId, Resolution, RogueMode, Shannons, Thresholds, WorkerId } from './types.ts';

export interface DemoScene {
  scene_id: DemoSceneId;
  title: string;
  /** кадров анимации в сцене */
  frames: number;
  res: Resolution;
  spp: number;
}

// Числа res/spp/frames замерены (1,5–3 с на кадр на CPU, SPEC §8.4), см. docs/modules/scenes.md; меняются только значения.
export const DEMO_SCENES: readonly DemoScene[] = [
  { scene_id: 'neon-fiber-crystal', title: 'Neon Fiber Crystal', frames: 48, res: { width: 384, height: 216 }, spp: 12 },
  { scene_id: 'architectural-loft', title: 'Architectural Loft', frames: 48, res: { width: 384, height: 216 }, spp: 11 },
  { scene_id: 'low-poly-cyber-rover', title: 'Low-Poly Cyber Rover', frames: 48, res: { width: 384, height: 216 }, spp: 20 },
];

/** Демо-джоб по умолчанию (SPEC §6.4). */
export const DEFAULT_JOB_FRAMES = 24;
/** 0,15 CKB (SPEC §10.4). */
export const DEFAULT_PRICE_PER_FRAME: Shannons = 15_000_000;

/** Эталон: ширина 128, высота — по пропорции кадра (128×72 для 16:9), 16 spp + денойз OIDN только у эталона (docs/modules/scenes.md, «Калибровка верификатора»). */
export const REF_WIDTH = 128;
export const REF_SPP = 16;
export const TILE_SIZE = 64;
/** Потолок пикселей кадра (1080p): PNG крупнее отклоняется по IHDR до распаковки (память под недоверенный кадр). */
export const MAX_FRAME_PIXELS = 1920 * 1080;

/** Пороги по умолчанию (SPEC §5.1); калибруются по записи (N11). Сервер может переопределить env. */
export const DEFAULT_THRESHOLDS: Thresholds = { ssim_min: 0.75, tile_ssim_min: 0.95, laplace_ratio_min: 0.5 };

export const WORKER_IDS: readonly WorkerId[] = ['w1', 'w2', 'w3'];
export const ROGUE_MODES: readonly RogueMode[] = ['wrong_key', 'garbage', 'upscale'];
/** id джоба и имя записи Replay (без флага g: .test не хранит состояние). */
export const JOB_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Потолок загружаемого .blend (SPEC). */
export const MAX_BLEND_BYTES = 25 * 1024 * 1024;
/** Потолок стороны кадра: PNG с большей стороной отклоняется по IHDR. */
export const MAX_FRAME_SIDE = 8192;
