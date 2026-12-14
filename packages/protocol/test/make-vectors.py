"""Тест-векторы AC-2/AC-3 на кадрах демо-сцен (framemesh-920.4).
Запуск (Blender 4.5.17, один процесс на сцену, рендеры по одному, -t 2):
  blender -b --disable-autoexec scenes/<id>.blend -t 2 --python packages/protocol/test/make-vectors.py -- <id> <k> <outdir> <tmpdir>
Параметры сцен (res, spp) — DEMO_SCENES в packages/protocol/src/constants.ts; REF_WIDTH 128, REF_SPP 16, TILE 64.
Рендер — как SPEC §8.1: CYCLES CPU, seed 7, adaptive выключен, denoise выключен везде, кроме эталона (OIDN).
Без Blender: python3 packages/protocol/test/make-vectors.py --strip [dir] — очищает уже лежащие PNG до IHDR/IDAT/IEND.
Выход: <id>-{honest,ref,tile,fake-frame,fake-upscale,fake-upscale8,fake-spp}.png,
(проба §5.2: border-тайл против кропа — max|Δ| печатается здесь, SSIM — в vectors.test.ts), vectors.json.
"""
import glob
import json
import os
import struct
import sys

KEEP = (b"IHDR", b"PLTE", b"tRNS", b"IDAT", b"IEND")  # как stripPng воркера; decodePng (ADR-0009) принимает только их


def strip_chunks(path):
    """Убирает из PNG все чанки, кроме KEEP (eXIf, oFFs, pHYs...) без перекодирования IDAT: байты и CRC оставшихся прежние."""
    b = open(path, "rb").read()
    out, p = [b[:8]], 8
    while p < len(b):
        n = struct.unpack(">I", b[p : p + 4])[0]
        if b[p + 4 : p + 8] in KEEP:
            out.append(b[p : p + 12 + n])
        p += 12 + n
    open(path, "wb").write(b"".join(out))


if "--strip" in sys.argv:  # python3 packages/protocol/test/make-vectors.py --strip [dir]: очистить лежащие файлы, без Blender
    d = sys.argv[sys.argv.index("--strip") + 1 :]
    for f in sorted(glob.glob(os.path.join(d[0] if d else os.path.join(os.path.dirname(os.path.abspath(__file__)), "vectors"), "*.png"))):
        strip_chunks(f)
    sys.exit(0)

import bpy
import numpy as np

SCENES = {"neon-fiber-crystal": 12, "architectural-loft": 11, "low-poly-cyber-rover": 20}
W, H, REF_W, REF_SPP, TILE, FAKE_SPP = 384, 216, 128, 16, 64, 4  # REF_SPP — constants.ts; эталон с денойзом OIDN (только он)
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
    if border:  # (x, y) от левого верхнего угла в пикселях; Blender — доли от нижнего края
        x, y = border
        # сдвиг на полпикселя: Blender отбрасывает дробную часть у border × res во float32, без сдвига
        # граница иногда уезжает на пиксель (при H=216 тайл 64×65 или 64×63)
        r.border_min_x, r.border_max_x = (x + 0.5) / w, (x + TILE + 0.5) / w
        r.border_min_y, r.border_max_y = (h - y - TILE + 0.5) / h, (h - y + 0.5) / h
    sc.frame_set(sc.frame_start + frame)
    r.image_settings.file_format = "PNG"
    r.filepath = path
    bpy.ops.render.render(write_still=True)


def load(path):  # → float64 (h, w, 3) в [0,1], строки сверху вниз
    im = bpy.data.images.load(path)
    w, h = im.size
    a = np.array(im.pixels[:], dtype=np.float64).reshape(h, w, 4)[::-1, :, :3]
    bpy.data.images.remove(im)
    return a


def save(path, a):  # a: (h, w, 3) сверху вниз
    h, w = a.shape[:2]
    rgba = np.concatenate([np.clip(a, 0, 1), np.ones((h, w, 1))], axis=2)[::-1]
    im = bpy.data.images.new("o", w, h)
    im.pixels = rgba.ravel().tolist()
    im.filepath_raw, im.file_format = path, "PNG"
    im.save()
    bpy.data.images.remove(im)
    strip_chunks(path)


def cubic(a, n, axis):  # бикубика Catmull-Rom (a=-0.5), центры пикселей, зажатые края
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
# тайл — в самом «текстурном» месте: максимум дисперсии яркости эталона в окне 64/3 ≈ 21 px, шаг 3 px полного кадра
g, s = luma(ref), TILE * REF_W // W  # окно в эталоне (21)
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
assert tile.shape == crop.shape, f"тайл {tile.shape} вместо {crop.shape} при (x, y)=({x}, {y})"
d = np.abs(tile - crop) * 255
tc = {"max_abs_diff_8bit": float(d.max()), "mean_abs_diff_8bit": float(d.mean())}
render(p("fake-frame"), W, H, spp, k + 5)
save(o("fake-frame"), load(p("fake-frame")))
# подделка «апскейл»: рендер шириной REF_W (128×72) при 4 spp, растянутый бикубикой (коэффициент 3) до полного кадра
render(p("small"), REF_W, H * REF_W // W, FAKE_SPP, k)
save(o("fake-upscale"), cubic(cubic(load(p("small")), H, 0), W, 1))
render(p("small8"), W // 8, H // 8, FAKE_SPP, k)  # 48×27, мельче эталона: ловится уже по SSIM
save(o("fake-upscale8"), cubic(cubic(load(p("small8")), H, 0), W, 1))
render(p("fake-spp"), W, H, FAKE_SPP, k)
save(o("fake-spp"), load(p("fake-spp")))
jp = os.path.join(out, "vectors.json")  # дописываем записи сцены: вердикты — ожидаемые, проверяет vectors.test.ts
vs = [v for v in (json.load(open(jp)) if os.path.exists(jp) else []) if v["scene"] != sid]
for name, frame, want in [("honest", "honest", "PASS"), ("k+5", "fake-frame", "SSIM_FAIL"), ("upscale-x3", "fake-upscale", "TILE_FAIL"), ("upscale-1/8", "fake-upscale8", "SSIM_FAIL"), ("4spp", "fake-spp", "TILE_FAIL")]:
    vs.append({"name": f"{sid} {name}", "scene": sid, "k": k, "frame": f"{sid}-{frame}.png", "ref": f"{sid}-ref.png", "tile": f"{sid}-tile.png", "x": x, "y": y, "expect": want})
json.dump(vs, open(jp, "w"), indent=1)
print("tilecrop", sid, json.dumps(tc), "ref_var", var)
