# blender -b --factory-startup --python addon/test_render.py   (exit 1 on failure)
import io
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import threading
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import addon_utils
import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
MOD = "framemesh_addon"
FRAMES = 3


def tiny_png():
    def chunk(t, d):
        c = t + d
        return struct.pack(">I", len(d)) + c + struct.pack(">I", zlib.crc32(c))
    raw = zlib.compress(b"\x00\xff\x00\x00")
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", raw) + chunk(b"IEND", b""))


def output_zip():
    buf = io.BytesIO()
    import zipfile
    with zipfile.ZipFile(buf, "w") as z:
        for k in range(FRAMES):
            z.writestr(f"frame_{k + 1:04d}.png", tiny_png())
    return buf.getvalue()


class Mock(BaseHTTPRequestHandler):
    posts = []
    polls = 0
    fail_status = None

    def log_message(self, *a):
        pass

    def send(self, code, body, ctype="application/json"):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        Mock.posts.append((self.path, self.headers["Content-Type"], body))
        self.send(200, {"job_id": "job1", "status": "queued"})

    def do_GET(self):
        if self.path == "/api/jobs/job1":
            Mock.polls += 1
            st = Mock.fail_status or ("done" if Mock.polls >= 3 else "running")
            self.send(200, {"job_id": "job1", "status": st, "frames": FRAMES})
        elif self.path == "/api/jobs/job1/output.zip":
            if Mock.polls < 3:
                self.send(409, {"error": "job has not ended"})
            else:
                self.send(200, output_zip(), "application/zip")
        elif self.path == "/api/network":
            self.send(200, {"nodes": [], "channels": [{"ready": True}, {"ready": False}], "hub_peers": [],
                            "explorer_tx_url": ""})
        else:
            self.send(404, {"error": "not found"})


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)


def refused(why):
    """bpy turns report({'ERROR'}) + CANCELLED into RuntimeError when called from Python."""
    try:
        bpy.ops.framemesh.render()
    except RuntimeError as e:
        check("FrameMesh:" in str(e), f"{why}: {e}")
        return
    raise AssertionError(f"{why}: operator did not refuse")


def main():
    work = tempfile.mkdtemp()
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    addon_path = os.path.join(HERE, "framemesh_addon.py")
    try:
        # install + enable like a user would
        bpy.ops.preferences.addon_install(filepath=addon_path, overwrite=True)
        addon_utils.enable(MOD, default_set=False)
        mod = sys.modules[MOD]
        check(mod.bl_info["name"] == "FrameMesh", "bl_info")
        check(any(a.__name__ == MOD for a in addon_utils.modules()), "addon not installed")
        check(hasattr(bpy.types, "RENDER_PT_framemesh") and hasattr(bpy.types, "FRAMEMESH_OT_render"), "not registered")

        scene = bpy.context.scene
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 24
        scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = 400, 200, 50
        scene.frame_start, scene.frame_end = 1, FRAMES
        out = os.path.join(work, "out")
        scene.render.filepath = out + os.sep
        scene.framemesh_url = f"http://127.0.0.1:{srv.server_address[1]}"
        scene.framemesh_price = "0.15"
        mod.POLL_INTERVAL_S = 0.01

        check(bpy.ops.framemesh.render() == {"FINISHED"}, "render did not finish")
        path, ctype, body = Mock.posts[0]
        check(path == "/api/jobs" and ctype.startswith("multipart/form-data; boundary="), "post shape")
        for name, val in (("price", b"15000000"), ("frames", b"3"), ("width", b"200"), ("height", b"100"), ("spp", b"24")):
            check(re.search(rb'name="%s"\r\n\r\n%s\r\n' % (name.encode(), val), body), f"field {name}")
        check(re.search(rb'name="blend"; filename="scene.blend"\r\n.*?\r\n\r\nBLENDER', body, re.S), "blend part")
        check(sorted(os.listdir(out)) == [f"frame_{k:04d}.png" for k in range(1, FRAMES + 1)], os.listdir(out))
        check(open(os.path.join(out, "frame_0001.png"), "rb").read(8) == b"\x89PNG\r\n\x1a\n", "png")
        check(mod.network_summary(scene.framemesh_url) == "1/2 channels ready", "network")

        # bad price: refused, nothing posted
        n = len(Mock.posts)
        for bad in ("abc", "0", "-1", "0.123456789", "nan", "1e20"):
            scene.framemesh_price = bad
            refused(f"price {bad!r}")
        check(len(Mock.posts) == n, "posted with a bad price")
        scene.framemesh_price = "21.47483648"  # above 2^31 shannons: must be fine
        check(mod.price_to_shannons(scene.framemesh_price) == 2147483648, "big price")

        # failed job
        scene.framemesh_price = "0.15"
        Mock.fail_status = "failed"
        refused("failed job")
        Mock.fail_status = None

        # coordinator down
        srv.shutdown()
        srv.server_close()
        mod.HTTP_TIMEOUT_S = mod.UPLOAD_TIMEOUT_S = 2
        refused("unreachable coordinator")

        addon_utils.disable(MOD, default_set=False)
        check(not hasattr(bpy.types, "RENDER_PT_framemesh"), "panel left")
        check(not hasattr(bpy.types, "FRAMEMESH_OT_render"), "operator left")
        check(not hasattr(bpy.types.Scene, "framemesh_price") and not hasattr(bpy.types.Scene, "framemesh_url"), "props left")
        print("OK")
    finally:
        shutil.rmtree(work, ignore_errors=True)
        for p in addon_utils.paths():
            f = os.path.join(p, MOD + ".py")
            if os.path.dirname(p).startswith(bpy.utils.user_resource("SCRIPTS")) and os.path.exists(f):
                os.remove(f)


try:
    main()
except BaseException as e:  # Blender -b exits 0 on script errors otherwise
    import traceback
    traceback.print_exc()
    print("FAIL:", repr(e))
    sys.exit(1)
