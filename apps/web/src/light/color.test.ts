import { describe, expect, it } from 'vitest';
import { CFG } from './config.ts';
import type { FrameColor } from './analyze.ts';
import { accentColor, barColor, chroma, css, fromLch, hue, hueDistance, linearToOklab, linearToSrgb, normalize, oklabToLinear, srgbToLinear, toGamut } from './color.ts';

describe('OKLab', () => {
  it('white is L 1 with no chroma, black is L 0', () => {
    const white = linearToOklab(1, 1, 1);
    expect(white[0]).toBeCloseTo(1, 4);
    expect(chroma(white)).toBeLessThan(1e-4);
    expect(linearToOklab(0, 0, 0)[0]).toBe(0);
  });

  it('a round trip returns the color', () => {
    for (const rgb of [[0.2, 0.5, 0.9], [1, 0, 0], [0.01, 0.01, 0.01]]) {
      oklabToLinear(linearToOklab(rgb[0]!, rgb[1]!, rgb[2]!)).forEach((v, i) => expect(v).toBeCloseTo(rgb[i]!, 5));
    }
  });

  it('the sRGB table matches the inverse function', () => {
    for (const byte of [0, 1, 10, 128, 255]) expect(linearToSrgb(srgbToLinear(byte)) * 255).toBeCloseTo(byte, 3);
  });

  it('hue and hue distance wrap around the circle', () => {
    expect(hue(fromLch(0.7, 0.1, 250))).toBeCloseTo(250, 6);
    expect(hueDistance(350, 10)).toBe(20);
    expect(hueDistance(28, 208)).toBe(180);
  });
});

describe('normalize', () => {
  it('sets the role L, keeps the hue, clamps chroma to the bounds', () => {
    const dull = normalize(fromLch(0.3, 0.01, 140), CFG.roles.bar);
    expect(dull[0]).toBe(CFG.roles.bar.l);
    expect(chroma(dull)).toBeCloseTo(CFG.roles.bar.min, 6);
    expect(hue(dull)).toBeCloseTo(140, 4);
    expect(chroma(normalize(fromLch(0.5, 0.3, 140), CFG.roles.bar))).toBeLessThanOrEqual(CFG.roles.bar.max + 1e-9);
  });

  it('a gray frame stays without chroma', () => {
    expect(normalize(fromLch(0.4, 0.02, 90), CFG.roles.accent, true)).toEqual([0.8, 0, 0]);
  });

  it('a color outside the sRGB gamut loses chroma, not hue', () => {
    const blue = toGamut(fromLch(0.8, 0.3, 264));
    expect(hue(blue)).toBeCloseTo(264, 3);
    expect(chroma(blue)).toBeLessThan(0.3);
    oklabToLinear(blue).forEach((v) => (expect(v).toBeGreaterThan(-1e-3), expect(v).toBeLessThan(1 + 1e-3)));
  });
});

describe('css', () => {
  it('writes oklch with rounding; gray has hue 0', () => {
    expect(css(fromLch(0.78, 0.1234, 250.04))).toBe('oklch(0.78 0.123 250)');
    expect(css([0.5, 0, 0], 0.5)).toBe('oklch(0.5 0 0 / 0.5)');
  });
});

const fc = (over: Partial<FrameColor>): FrameColor => ({ frameId: 0, gray: false, palette: [], dominant: [0.5, 0, 0], accentHue: null, histogram: new Uint8Array(32), ...over });

describe('role colors', () => {
  it('barcode bar: L 0.72, dominant hue, chroma within 0.05..0.18; a gray frame is neutral', () => {
    expect(barColor(fc({ dominant: fromLch(0.3, 0.3, 140) }))).toBe('oklch(0.72 0.18 140)');
    expect(barColor(fc({ dominant: fromLch(0.3, 0.01, 140) }))).toBe('oklch(0.72 0.05 140)');
    expect(barColor(fc({ gray: true, dominant: fromLch(0.3, 0.02, 140) }))).toBe('oklch(0.72 0 0)');
  });

  it('accent: L 0.80, chroma of the palette color with the accent hue within 0.10..0.18; no hue means white', () => {
    const palette = [fromLch(0.5, 0.04, 250), fromLch(0.4, 0.2, 140)];
    expect(accentColor(fc({ palette, accentHue: hue(palette[0]!) }))).toBe('oklch(0.8 0.1 250)');
    expect(accentColor(fc({ palette, accentHue: hue(palette[1]!) }))).toBe('oklch(0.8 0.18 140)');
    expect(accentColor(fc({ palette, accentHue: null }))).toBe('oklch(0.93 0 0)');
  });
});
