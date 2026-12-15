# Module scenes

- Owner: naezo (see OWNERS)
- Paths: scenes/
- Contracts: docs/architecture/contracts/protocol.md (`DEMO_SCENES` in `packages/protocol/src/constants.ts`)
- Related ADRs: none

## Purpose

Three procedural demo scenes (SPEC §8.4): no external assets, no drivers or scripts inside the `.blend`.
Cycles CPU, denoise and adaptive sampling off, seed 7, frames 1..48 (24 fps), animation by keyframes.

## Public API

- Build (reproducible, Blender 4.5.17 LTS): `blender -b --factory-startup --python scenes/build.py`
  → `scenes/{neon-fiber-crystal,architectural-loft,low-poly-cyber-rover}.blend` (0.1–0.2 MB each, limit 5 MB).
- Render frame `k` (SPEC §8.1), `W H SPP` from the table:
  `blender -b --disable-autoexec scenes/<id>.blend --python-expr "import bpy;s=bpy.context.scene;s.render.engine='CYCLES';s.cycles.device='CPU';s.cycles.seed=7;s.cycles.samples=SPP;s.cycles.use_denoising=False;s.cycles.use_adaptive_sampling=False;s.render.resolution_x=W;s.render.resolution_y=H;s.render.resolution_percentage=100" -t 2 -o /tmp/job/f_#### -F PNG -f k`
- Frame SSIM: `blender -b --factory-startup --python scenes/ssim.py -- a.png b.png` (gray, downscaled to the reference width of 128 px, 7×7 window).
- Reproducibility: two rebuilds in a row give pixel-identical frames (no UV spheres: the edge order of `primitive_uv_sphere_add` varies between runs, so ico spheres are used). Stamps are off; the PNGs keep only `tEXt cycles.ViewLayer.*` (render time, samples), which differ between runs; the pixel chunks match.
Keep the numbers of the `SCENES` table in `build.py` equal to `DEMO_SCENES`.

| scene_id | res | spp | frames | frame, s (-t 2) | SSIM k vs k+5 (1/6, 12/17, 30/35, 43/48) |
| --- | --- | --- | --- | --- | --- |
| neon-fiber-crystal | 384×216 | 12 | 48 | 1.7–2.15 | 0.44 / 0.53 / 0.46 / 0.50 |
| architectural-loft | 384×216 | 11 | 48 | 1.6–2.6 | 0.68 / 0.41 / 0.35 / 0.67 |
| low-poly-cyber-rover | 384×216 | 20 | 48 | 1.65–2.1 | 0.57 / 0.37 / 0.39 / 0.57 |

The measurement is the wall time of the whole process (Blender start ~0.4 s included), on the developer's 18-core machine, frames
1, 6, 12, 17, 30, 35, 43, 48, rendered one at a time. Under load from neighbouring processes the time varies (up to 3–4 s and
single outliers); re-measure on the stand. 640×360 at 64 spp takes 17–80 s: a resolution above ~400 px at
1.5–3 s on 2 threads is out of reach.

## Preview

- Neon Fiber Crystal: a dark studio, a glossy floor (Voronoi + bump), a cluster of metal crystals,
  neon torus fibers (emission) rotate, the camera flies an arc of ~110°.
- Architectural Loft: a brick wall (Brick), a wooden floor (Wave), a sofa, a table, lamps; the camera moves
  along the wall, the "window" (area light) slides and changes the shadows.
- Low-Poly Cyber Rover: flat shading of the terrain (Displace + Noise), a rover with neon stripes and rotating
  wheels drives in a straight line, the camera swings around it (an arc of about 75°).

## Depends on

Blender 4.5.17 only (`bpy`, numpy from Blender for `ssim.py`).

## Notes for the worker

Textures are bound to Object coordinates (metres), otherwise the scale drifts. `*.blend1` files are not committed.

## Border tile probe (SPEC §5.2, framemesh-920.4)

`use_border` + `use_crop_to_border` at full resolution and target spp, seed 7, against a crop of the full render
of the same frame (k = 12 / 42 / 1, a 64×64 tile in a "textured" place of the reference). Recipe for (x, y) from the top-left corner,
Blender fractions count from the bottom edge and **with a half-pixel shift**:
`border_min_x = (x+0.5)/w`, `border_max_x = (x+64+0.5)/w`, `border_min_y = (h−y−64+0.5)/h`, `border_max_y = (h−y+0.5)/h`.
Reason: Blender drops the fractional part of border × res (float32); without the shift at H=216 the tile is not 64×64 for 11 of 153 values of y
(y=36 → 64×65, y=93 → 64×63). With the shift it is 64×64 for every y, at the frame edges too.
Gray SSIM 0.9989 / 0.9974 / 0.9997 (neon / loft / rover), max|Δ| = 2/255 per channel (different sample order),
mean ≈ 0.3/255. The threshold SSIM ≥ 0.99 holds.
Vectors: `packages/protocol/test/make-vectors.py` (`packages/protocol/test/vectors/`, 2.2 MB; k = 12 / 42 / 1 for neon / loft / rover — k is chosen so that the ×3 upscale passes level 1).

## Verifier calibration (framemesh-920.4)

Experiment: 3 scenes × k ∈ {1, 12, 24, 36, 42} (42 so that k+5 ≤ 47), 15 pairs. Level 1 SSIM (frame → gray →
128×72 by area, Gaussian window 11) of an honest frame against the reference, a different frame (k+5), a ×3 upscale
(render 128×72 at 4 spp → Catmull-Rom bicubic to 384×216) and 1/8 (48×27, 4 spp → ×8). The reference is 128×72, time is the
mean over frames, one Blender process, `-t 2`, machine under load (spread ×2–3).

| reference | honest min | k+5 max | ×3 upscale min…max | 1/8 max | reference time, s |
| --- | --- | --- | --- | --- | --- |
| 4 spp | 0.463 | 0.520 | 0.951…0.977 (≈ the reference itself) | 0.538 | 0.06–0.08 |
| 16 spp | 0.748 | 0.584 | 0.514…0.830 | 0.627 | 0.2–0.3 |
| 36 spp | 0.832 | 0.614 | 0.532…0.849 | 0.654 | 0.4–0.7 |
| 64 spp | 0.884 | 0.627 | 0.548…0.852 | 0.664 | 1.0–1.6 |
| 4 spp + OIDN | 0.850 | 0.656 | 0.569…0.898 | 0.675 | 0.2–0.9 |
| **16 spp + OIDN** | **0.880** | **0.640** | 0.551…0.848 | 0.674 | 0.4–0.6 (outliers up to 1.9) |

Noise fixes in the scenes (caustics off, clamp_indirect 4, bounces 3, blur_glossy 1) had no effect: the honest min
for a 4 spp reference is 0.474 against 0.463, loft got slower (4.6 s per frame) — not applied.

Chosen: REF_SPP = 16 with OIDN denoise (`use_denoising=True, denoiser=OPENIMAGEDENOISE`) **for the reference only**;
the worker's frame and the tile have no denoise. `DEFAULT_THRESHOLDS`: `ssim_min` 0.75 (honest min 0.880 ≥ 0.85; k+5 max 0.640 ≤ 0.65),
`tile_ssim_min` 0.95 (honest tile ≥ 0.997; a 4 spp fake ≤ 0.753 at the chosen k, 0.881 for neon k=12 at 4 spp),
`laplace_ratio_min` 0.5. A 4 spp reference without denoise is unusable: honest SSIM 0.46–0.79 and the ×3 upscale = the reference itself.
With a 16 spp + OIDN reference the ×3 upscale gives SSIM 0.55–0.85, so part of it is caught already by level 1 (also a rejection);
the vectors are taken where it is ≥ ssim_min and fails on the tile. The reference time ~0.5 s is borderline for three workers.

Vectors (SSIM / tile_score / laplace_ratio): honest 0.880/0.999/0.998 · 0.968/0.997/0.999 · 0.945/1.000/1.000;
k+5 SSIM_FAIL 0.48 · 0.64 · 0.52; upscale ×3 TILE_FAIL 0.839/0.586/0.091 · 0.775/0.717/0.083 · 0.762/0.488/0.121;
4 spp TILE_FAIL 0.847/0.882/1.67 · 0.935/0.753/2.60 · 0.890/0.545/3.75 (neon · loft · rover).
