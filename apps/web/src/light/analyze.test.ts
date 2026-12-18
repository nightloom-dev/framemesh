import { describe, expect, it } from 'vitest';
import { accentIndex, analyze, lumaHistogram } from './analyze.ts';
import { chroma, hue, hueDistance, linearToOklab, srgbToLinear } from './color.ts';
import { CFG } from './config.ts';

const W = 64;
const H = 36;
type Rgb = [number, number, number];

/** 64×36 frame: background and rectangles [x0, y0, x1, y1, color]. */
function frame(bg: Rgb, rects: [number, number, number, number, Rgb][] = []): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const hit = rects.findLast(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
      px.set([...(hit ? hit[4] : bg), 255], (y * W + x) * 4);
    }
  }
  return px;
}

const lab = (c: Rgb) => linearToOklab(srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2]));
const near = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) < 0.02;

describe('analyze: palette', () => {
  it('five colors in order: most saturated, largest, darkest, lightest, remaining', () => {
    const [GRAY, MAGENTA, BLACK, WHITE, OLIVE]: [Rgb, Rgb, Rgb, Rgb, Rgb] = [[120, 120, 120], [230, 40, 220], [5, 5, 5], [250, 250, 250], [120, 120, 80]];
    const fl = analyze(4, frame(GRAY, [[32, 0, 40, H, MAGENTA], [40, 0, 48, H, BLACK], [48, 0, 56, H, WHITE], [56, 0, W, H, OLIVE]]));
    expect(fl.frameId).toBe(4);
    expect(fl.palette).toHaveLength(5);
    [MAGENTA, GRAY, BLACK, WHITE, OLIVE].forEach((c, i) => expect(near(fl.palette[i]!, lab(c))).toBe(true));
  });

  it('single-color frame: the palette still has five', () => {
    expect(analyze(0, frame([40, 90, 200])).palette).toHaveLength(5);
  });
});

describe('analyze: gray, accent, dominant', () => {
  it('gray frame: gray, no accent, colorless dominant', () => {
    const fl = analyze(0, frame([40, 40, 40], [[10, 10, 30, 20, [200, 200, 200]]]));
    expect(fl.gray).toBe(true);
    expect(fl.accentHue).toBeNull();
    expect(chroma(fl.dominant)).toBeLessThan(CFG.analysis.grayChroma);
  });

  it('accent is the hue of the most saturated color', () => {
    const fl = analyze(0, frame([30, 30, 60], [[0, 0, 20, 36, [20, 160, 230]], [40, 0, 64, 18, [220, 220, 220]]]));
    expect(fl.gray).toBe(false);
    expect(accentIndex(fl.palette)).toBe(0);
    expect(fl.accentHue).toBe(hue(fl.palette[0]!));
  });

  it('red scene: the accent takes the next most saturated color, not the error hue', () => {
    const fl = analyze(0, frame([200, 30, 30], [[0, 0, 24, 36, [40, 90, 200]]]));
    expect(hueDistance(hue(fl.palette[0]!), CFG.analysis.errorHue)).toBeLessThan(CFG.analysis.errorHueRange); // the most saturated one is red
    expect(fl.accentHue).not.toBeNull();
    expect(hueDistance(fl.accentHue!, CFG.analysis.errorHue)).toBeGreaterThanOrEqual(CFG.analysis.errorHueRange);
    expect(hueDistance(fl.accentHue!, hue(lab([40, 90, 200])))).toBeLessThan(5);
  });

  it('red only: the accent is white, but the frame is colored and the dominant is red', () => {
    const fl = analyze(0, frame([210, 30, 25]));
    expect(fl.gray).toBe(false);
    expect(fl.accentHue).toBeNull();
    expect(chroma(fl.dominant)).toBeGreaterThan(CFG.analysis.grayChroma);
  });

  it('dominant is the largest colored cluster by area, not the gray background', () => {
    // the gray background is largest, green is the largest colored one, the purple patch is smaller
    const fl = analyze(0, frame([90, 90, 90], [[0, 0, 24, H, [30, 110, 60]], [56, 0, W, 8, [250, 40, 230]]]));
    expect(hueDistance(hue(fl.dominant), hue(lab([30, 110, 60])))).toBeLessThan(10);
  });
});

describe('analyze: general', () => {
  const busy = frame([20, 30, 80], [[5, 5, 25, 15, [240, 200, 90]], [40, 10, 60, 30, [90, 200, 240]], [30, 28, 34, 32, [255, 255, 255]]]);

  it('deterministic: same frame, same color', () => {
    expect(analyze(3, busy)).toEqual(analyze(3, busy));
  });

  it('histogram: 32 bins, max is 255; same as lumaHistogram', () => {
    const fl = analyze(0, busy);
    expect(fl.histogram).toHaveLength(32);
    expect(Math.max(...fl.histogram)).toBe(255);
    expect(lumaHistogram(busy, W, H)).toEqual(fl.histogram);
  });

  it('fits the worker budget', () => {
    analyze(0, busy); // warm-up
    let best = Infinity;
    for (let i = 0; i < 15; i++) {
      const t = performance.now();
      analyze(i, busy);
      best = Math.min(best, performance.now() - t);
    }
    // ponytail: the budget is 5 ms per frame; take the best run plus headroom for slow CI
    expect(best).toBeLessThan(15);
  });
});
