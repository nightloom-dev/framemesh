"""SSIM of grayscale images downscaled to the reference render width 128 (criterion N5). Run (needs numpy from Blender):
blender -b --factory-startup --python scenes/ssim.py -- a.png b.png
"""
import sys

import bpy
import numpy as np


def gray_small(path, width=128):  # reference render width REF_WIDTH (SPEC §4.1)
    im = bpy.data.images.load(path)
    w, h = im.size
    px = np.array(im.pixels[:], dtype=np.float64).reshape(h, w, 4)
    g = px[..., :3] @ [0.299, 0.587, 0.114]
    step = w // width
    h, w = h // step * step, w // step * step
    return g[:h, :w].reshape(h // step, step, w // step, step).mean(axis=(1, 3))


def box(a, k=7):
    c = a.cumsum(0).cumsum(1)
    c = np.pad(c, ((1, 0), (1, 0)))
    return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)


def ssim(a, b, k=7):
    c1, c2 = 0.01**2, 0.03**2
    ma, mb = box(a, k), box(b, k)
    va, vb, cov = box(a * a, k) - ma * ma, box(b * b, k) - mb * mb, box(a * b, k) - ma * mb
    return float((((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma**2 + mb**2 + c1) * (va + vb + c2))).mean())


if __name__ == "__main__":
    p = sys.argv[sys.argv.index("--") + 1:]
    print("SSIM", round(ssim(gray_small(p[0]), gray_small(p[1])), 3))
