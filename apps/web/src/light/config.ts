/** Frame color analysis constants (design system, section 4). Tune them only here. */
export const CFG = {
  analysis: {
    w: 64,
    h: 36,
    /** histogram firefly guard: luma is clipped at this percentile */
    firefly: 0.99,
    paletteSize: 5,
    /** the frame is gray if the palette's max chroma is below this */
    grayChroma: 0.03,
    /** error hue and the band around it that the accent avoids */
    errorHue: 28,
    errorHueRange: 30,
    kmeansIters: 8,
    histogramBins: 32,
  },
  /** role color: fixed L, frame chroma × mul clamped to min..max */
  roles: {
    accent: { l: 0.8, mul: 1, min: 0.1, max: 0.18 },
    bar: { l: 0.72, mul: 1, min: 0.05, max: 0.18 },
  },
  grain: { size: 128 },
} as const;
