import { MAX_FRAME_PIXELS } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import { validRes } from './limits.ts';

describe('validRes', () => {
  it('accepts a frame within the pixel budget, on either side', () => {
    expect(validRes({ width: 128, height: 72 })).toBe(true);
    expect(validRes({ width: 1920, height: 1080 })).toBe(true);
    expect(validRes({ width: MAX_FRAME_PIXELS, height: 1 })).toBe(true);
    expect(validRes({ width: 1, height: MAX_FRAME_PIXELS })).toBe(true);
  });

  it.each([
    ['zero height', { width: 128, height: 0 }],
    ['negative height', { width: 128, height: -1 }],
    ['fractional height', { width: 128, height: 72.5 }],
    ['string height', { width: 128, height: '72' }],
    ['missing height', { width: 128 }],
    ['zero width', { width: 0, height: 72 }],
    ['fractional width', { width: 1.5, height: 72 }],
    ['missing width', { height: 72 }],
    ['too many pixels', { width: 1921, height: 1080 }],
    ['null', null],
    ['undefined', undefined],
  ])('rejects %s', (_n, r) => {
    expect(validRes(r as never)).toBe(false);
  });
});
