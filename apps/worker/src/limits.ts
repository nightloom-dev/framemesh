import { MAX_FRAME_PIXELS } from '@framemesh/protocol';

/** Cycles seed is a signed 32-bit int. */
export const MAX_SEED = 0x7fffffff;

export const inRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** A frame size the worker will render: integer sides, at most MAX_FRAME_PIXELS pixels in all. */
export const validRes = (r: { width?: unknown; height?: unknown } | null | undefined): boolean =>
  typeof r === 'object' && r !== null && inRange(r.width, 1, MAX_FRAME_PIXELS) && inRange(r.height, 1, MAX_FRAME_PIXELS) &&
  r.width * r.height <= MAX_FRAME_PIXELS;
