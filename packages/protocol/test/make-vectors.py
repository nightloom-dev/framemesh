"""AC-2/AC-3 test vectors on demo scene frames (framemesh-920.4).
Run (Blender 4.5.17, one process per scene, one render at a time, -t 2):
  blender -b --disable-autoexec scenes/<id>.blend -t 2 --python packages/protocol/test/make-vectors.py -- <id> <k> <outdir> <tmpdir>
Scene parameters (res, spp): DEMO_SCENES in packages/protocol/src/constants.ts; REF_WIDTH 128, REF_SPP 16, TILE 64.
Render as in SPEC §8.1: CYCLES CPU, seed 7, adaptive off, denoise off everywhere except the reference render (OIDN).
Without Blender: python3 packages/protocol/test/make-vectors.py --strip [dir] strips existing PNGs down to IHDR/IDAT/IEND.
Output: <id>-{honest,ref,tile,fake-frame,fake-upscale,fake-upscale8,fake-spp}.png,
(§5.2 probe: border tile vs crop; max|Δ| is printed here, SSIM in vectors.test.ts), vectors.json.
"""
import glob
import json
import os
import struct
import sys

KEEP = (b"IHDR", b"PLTE", b"tRNS", b"IDAT", b"IEND")  # same as the worker's stripPng; decodePng (ADR-0009) accepts only these


def strip_chunks(path):
    """Drops every PNG chunk except KEEP (eXIf, oFFs, pHYs...) without re-encoding IDAT: remaining bytes and CRCs are unchanged."""
    b = open(path, "rb").read()
    out, p = [b[:8]], 8
    while p < len(b):
        n = struct.unpack(">I", b[p : p + 4])[0]
        if b[p + 4 : p + 8] in KEEP:
            out.append(b[p : p + 12 + n])
        p += 12 + n
    open(path, "wb").write(b"".join(out))


if "--strip" in sys.argv:  # python3 packages/protocol/test/make-vectors.py --strip [dir]: clean existing files, no Blender
    d = sys.argv[sys.argv.index("--strip") + 1 :]
    for f in sorted(glob.glob(os.path.join(d[0] if d else os.path.join(os.path.dirname(os.path.abspath(__file__)), "vectors"), "*.png"))):
        strip_chunks(f)
    sys.exit(0)

import bpy
import numpy as np

SCENES = {"neon-fiber-crystal": 12, "architectural-loft": 11, "low-poly-cyber-rover": 20}
W, H, REF_W, REF_SPP, TILE, FAKE_SPP = 384, 216, 128, 16, 64, 4  # REF_SPP from constants.ts; only the reference render is OIDN-denoised
sid, k, out, tmp = sys.argv[sys.argv.index("--") + 1:][:4]
k = int(k)
sc = bpy.context.scene
spp = SCENES[sid]


def render(path, w, h, samples, frame, border=None, denoise=False):
    r = sc.render
    sc.render.engine = "CYCLES"
    sc.cycles.device, sc.cycles.seed, sc.cycles.samples = "CPU", 7, samples
    sc.cycles.use_adaptive_sampling = False
    sc.cycles.use_denoising = denoise
    sc.cycles.denoiser = "OPENIMAGEDENOISE"
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    r.use_border = r.use_crop_to_border = border is not None
    if border:  # (x, y) from the top-left corner in pixels; Blender uses fractions from the bottom edge
        x, y = border
        # half-pixel offset: Blender truncates border × res in float32; without the offset
        # the edge sometimes drifts by a pixel (at H=216 the tile comes out 64×65 or 64×63)
        r.border_min_x, r.border_max_x = (x + 0.5) / w, (x + TILE + 0.5) / w
        r.border_min_y, r.border_max_y = (h - y - TILE + 0.5) / h, (h - y + 0.5) / h
    sc.frame_set(sc.frame_start + frame)
    r.image_settings.file_format = "PNG"
    r.filepath = path
    bpy.ops.render.render(write_still=True)


def load(path):  # → float64 (h, w, 3) in [0,1], rows top to bottom
    im = bpy.data.images.load(path)
    w, h = im.size
    a = np.array(im.pixels[:], dtype=np.float64).reshape(h, w, 4)[::-1, :, :3]
    bpy.data.images.remove(im)
    return a


def save(path, a):  # a: (h, w, 3) top to bottom
    h, w = a.shape[:2]
    rgba = np.concatenate([np.clip(a, 0, 1), np.ones((h, w, 1))], axis=2)[::-1]
    im = bpy.data.images.new("o", w, h)
    im.pixels = rgba.ravel().tolist()
    im.filepath_raw, im.file_format = path, "PNG"
    im.save()
    bpy.data.images.remove(im)
    strip_chunks(path)


def cubic(a, n, axis):  # Catmull-Rom bicubic (a=-0.5), pixel centers, clamped edges
    m = a.shape[axis]
    src = (np.arange(n) + 0.5) * m / n - 0.5
    i0 = np.floor(src).astype(int)
    t = src - i0
    wts = [-0.5 * t**3 + t**2 - 0.5 * t, 1.5 * t**3 - 2.5 * t**2 + 1, -1.5 * t**3 + 2 * t**2 + 0.5 * t, 0.5 * t**3 - 0.5 * t**2]
    res = 0
    for d, wt in zip(range(-1, 3), wts):
        idx = np.clip(i0 + d, 0, m - 1)
        sh = [1] * a.ndim
        sh[axis] = n
        res = res + np.take(a, idx, axis=axis) * wt.reshape(sh)
    return res


def luma(a):
    return a @ [0.299, 0.587, 0.114]


p = lambda name: os.path.join(tmp, name + ".png")
o = lambda name: os.path.join(out, f"{sid}-{name}.png")
render(p("ref"), REF_W, H * REF_W // W, REF_SPP, k, denoise=True)
ref = load(p("ref"))
# the tile goes to the most textured spot: max luma variance of the reference render in a 64/3 ≈ 21 px window, 3 px full-frame step
g, s = luma(ref), TILE * REF_W // W  # window in the reference render (21)
best = max(((g[j : j + s, i : i + s].var(), i * 3, j * 3) for j in range(0, g.shape[0] - s + 1) for i in range(0, g.shape[1] - s + 1)))
var, x, y = best
x, y = min(x, W - TILE), min(y, H - TILE)
save(o("ref"), ref)
render(p("honest"), W, H, spp, k)
honest = load(p("honest"))
save(o("honest"), honest)
render(p("tile"), W, H, spp, k, border=(x, y))
tile = load(p("tile"))
save(o("tile"), tile)
crop = honest[y : y + TILE, x : x + TILE]
assert tile.shape == crop.shape, f"tile {tile.shape} instead of {crop.shape} at (x, y)=({x}, {y})"
d = np.abs(tile - crop) * 255
tc = {"max_abs_diff_8bit": float(d.max()), "mean_abs_diff_8bit": float(d.mean())}
render(p("fake-frame"), W, H, spp, k + 5)
save(o("fake-frame"), load(p("fake-frame")))
# "upscale" fake: a REF_W-wide render (128×72) at 4 spp, bicubic-stretched (factor 3) to the full frame
render(p("small"), REF_W, H * REF_W // W, FAKE_SPP, k)
save(o("fake-upscale"), cubic(cubic(load(p("small")), H, 0), W, 1))
render(p("small8"), W // 8, H // 8, FAKE_SPP, k)  # 48×27, smaller than the reference render: caught by SSIM already
save(o("fake-upscale8"), cubic(cubic(load(p("small8")), H, 0), W, 1))
render(p("fake-spp"), W, H, FAKE_SPP, k)
save(o("fake-spp"), load(p("fake-spp")))
jp = os.path.join(out, "vectors.json")  # append the scene's entries: verdicts are expected values, checked by vectors.test.ts
vs = [v for v in (json.load(open(jp)) if os.path.exists(jp) else []) if v["scene"] != sid]
for name, frame, want in [("honest", "honest", "PASS"), ("k+5", "fake-frame", "SSIM_FAIL"), ("upscale-x3", "fake-upscale", "TILE_FAIL"), ("upscale-1/8", "fake-upscale8", "SSIM_FAIL"), ("4spp", "fake-spp", "TILE_FAIL")]:
    vs.append({"name": f"{sid} {name}", "scene": sid, "k": k, "frame": f"{sid}-{frame}.png", "ref": f"{sid}-ref.png", "tile": f"{sid}-tile.png", "x": x, "y": y, "expect": want})
json.dump(vs, open(jp, "w"), indent=1)
print("tilecrop", sid, json.dumps(tc), "ref_var", var)
