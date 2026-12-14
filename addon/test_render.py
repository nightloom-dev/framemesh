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


def bomb_zip():
    """Deflated 4 MiB of zeros whose headers (local and central) claim 10 bytes."""
    buf = io.BytesIO()
    import zipfile
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("frame_0001.png", b"\0" * (4 << 20))
    b = bytearray(buf.getvalue())
    b[22:26] = struct.pack("<I", 10)
    c = b.find(b"PK\x01\x02")
    b[c + 24:c + 28] = struct.pack("<I", 10)
    return bytes(b)


class Mock(BaseHTTPRequestHandler):
    posts = []
    polls = 0
    fail_status = None
    post_error = False
    zip_404 = False
    network_503 = False
    channels = [{"ready": True}, {"ready": False}]
    zip_bad = False
    zip_bomb = False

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
        if Mock.post_error:
            return self.send(400, {"error": Mock.post_error})
        self.send(200, {"job_id": "job1", "status": "queued"})

    def do_GET(self):
        if self.path == "/api/jobs/job1":
            Mock.polls += 1
            st = Mock.fail_status or ("done" if Mock.polls >= 3 else "running")
            self.send(200, {"job_id": "job1", "status": st, "frames": FRAMES})
        elif self.path == "/api/jobs/job1/output.zip":
            if Mock.zip_404:
                self.send(404, {"error": "output is not available"})
            elif Mock.polls < 3:
                self.send(409, {"error": "job has not ended"})
            else:
                z = output_zip()
                if Mock.zip_bomb:
                    z = bomb_zip()
                if Mock.zip_bad:  # flip bytes inside the first stored PNG: CRC mismatch
                    z = z[:60] + bytes(b ^ 0xFF for b in z[60:70]) + z[70:]
                self.send(200, z, "application/zip")
        elif self.path == "/api/network" and Mock.network_503:
            self.send(503, {"error": "node rpc is silent"})
        elif self.path == "/api/network":
            self.send(200, {"nodes": [], "channels": Mock.channels, "hub_peers": [],
                            "explorer_tx_url": ""})
        else:
            self.send(404, {"error": "not found"})


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)


def refused(why, text="FrameMesh:"):
    """bpy turns report({'ERROR'}) + CANCELLED into RuntimeError when called from Python."""
    try:
        bpy.ops.framemesh.render()
    except RuntimeError as e:
        check(text in str(e), f"{why}: {e}")
        return
    raise AssertionError(f"{why}: operator did not refuse")


def main():
    work = tempfile.mkdtemp()
    # never touch the user's Blender installation: addons go to a temp scripts dir
    os.environ["BLENDER_USER_SCRIPTS"] = os.path.join(work, "scripts")
    os.makedirs(os.environ["BLENDER_USER_SCRIPTS"])
    bpy.utils.refresh_script_paths()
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
        panel = bpy.types.RENDER_PT_framemesh
        check(panel.bl_context == "render" and panel.bl_space_type == "PROPERTIES", "panel is not in Render Properties")
        check(scene.framemesh_price == "0.15" and scene.framemesh_url == "http://localhost:8080", "defaults")
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 24
        scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = 400, 200, 50
        scene.frame_start, scene.frame_end = 1, FRAMES
        out = os.path.join(work, "out")
        scene.render.filepath = out + os.sep
        scene.framemesh_url = f"http://127.0.0.1:{srv.server_address[1]}"
        scene.framemesh_price = "0.15"
        mod.POLL_INTERVAL_S = 0.01
        scene.frame_step = 2
        refused("frame step 2", "Frame step must be 1")
        scene.frame_step = 1
        check(not Mock.posts, "posted with frame step 2")

        check(bpy.ops.framemesh.render() == {"FINISHED"}, "render did not finish")
        path, ctype, body = Mock.posts[0]
        check(path == "/api/jobs" and ctype.startswith("multipart/form-data; boundary="), "post shape")
        for name, val in (("price", b"15000000"), ("frames", b"3"), ("width", b"200"), ("height", b"100"), ("spp", b"24")):
            check(re.search(rb'name="%s"\r\n\r\n%s\r\n' % (name.encode(), val), body), f"field {name}")
        check(re.search(rb'name="blend"; filename="scene.blend"\r\n.*?\r\n\r\nBLENDER', body, re.S), "blend part")
        check(sorted(os.listdir(out)) == [f"frame_{k:04d}.png" for k in range(1, FRAMES + 1)], os.listdir(out))
        check(open(os.path.join(out, "frame_0001.png"), "rb").read(8) == b"\x89PNG\r\n\x1a\n", "png")
        check(scene.framemesh_network == "1/2 channels ready", scene.framemesh_network)
        scene.framemesh_network = ""
        check(bpy.ops.framemesh.network() == {"FINISHED"} and scene.framemesh_network == "1/2 channels ready", "network op")

        # bad price: refused, nothing posted
        n = len(Mock.posts)
        for bad in ("abc", "0", "-1", "0.123456789", "nan", "sNaN", "1e999999", "1.00000000000000000000000000001"):
            scene.framemesh_price = bad
            refused(f"price {bad!r}")
        check(len(Mock.posts) == n, "posted with a bad price")
        # no float, no IntProperty limit: the server decides what price is too high
        check(mod.price_to_shannons("21.47483648") == 2147483648, "price above 2^31 shannons")

        # network status down: the render still succeeds, only a warning
        scene.framemesh_price = "0.15"
        Mock.polls, Mock.network_503 = 0, True
        shutil.rmtree(out)
        check(bpy.ops.framemesh.render() == {"FINISHED"}, "503 on /api/network broke a good render")
        check(len(os.listdir(out)) == FRAMES and scene.framemesh_network == "unknown", "frames or status after 503")
        Mock.network_503 = False

        # foreign answer shape on /api/network: still only a warning, render FINISHED
        for odd in ([1], None):
            Mock.polls, Mock.channels = 0, odd
            check(bpy.ops.framemesh.render() == {"FINISHED"}, f"channels {odd!r} broke a good render")
            check(scene.framemesh_network == "unknown", f"status after channels {odd!r}")
        Mock.channels = [{"ready": True}, {"ready": False}]

        # broken entry in output.zip: readable error, not a traceback
        shutil.rmtree(out)
        Mock.polls, Mock.zip_bad = 0, True
        refused("broken zip", "output.zip is")
        Mock.zip_bad = False
        check(os.listdir(out) == [], f"leftovers after broken zip: {os.listdir(out)}")

        # zip bomb: small declared size, huge content; nothing (not even an empty png) is left behind
        Mock.polls, Mock.zip_bomb = 0, True
        refused("zip bomb", "output.zip is")
        Mock.zip_bomb = False
        check(os.listdir(out) == [], f"leftovers after zip bomb: {os.listdir(out)}")

        # server refuses the scene: its text reaches the user
        # the scene here has 24 samples, 3 frames, 200x100; the server text stays first, the hint follows it
        for text, hint in (
            ("spp must be an integer from 1 to 256", "the scene has 24 Cycles samples (Render Properties"),
            ("frames must be an integer from 1 to 48", "the scene has 3 frames (Output Properties"),
            ("resolution must be at least 128x64", "the render size is 200\u00d7100 (Output Properties"),
            ("price must be an integer from 1 to 1000000000", "the price is 0.15 CKB per frame (Render Properties"),
            ("something the add-on has never heard of", None),
        ):
            Mock.post_error = text
            try:
                bpy.ops.framemesh.render()
                raise AssertionError("400: operator did not refuse")
            except RuntimeError as e:
                m = str(e)
                check(f"coordinator answered 400: {text}" in m, f"400 text lost: {m}")
                if hint:
                    check(m.index(text) < m.index(hint), f"400 hint missing or before server text: {m}")
                else:
                    check(m.strip().endswith(text), f"unknown 400 got a hint: {m}")
        Mock.post_error = False

        # no frames in output.zip
        Mock.polls, Mock.zip_404 = 0, True
        refused("zip 404", "404")
        Mock.zip_404 = False

        # failed job
        for st in ("failed", "cancelled"):
            Mock.fail_status = st
            refused(f"{st} job", st)
        Mock.fail_status = None

        # coordinator down
        srv.shutdown()
        srv.server_close()
        mod.HTTP_TIMEOUT_S = mod.UPLOAD_TIMEOUT_S = 2
        refused("unreachable coordinator")

        addon_utils.disable(MOD, default_set=False)
        check(not hasattr(bpy.types, "RENDER_PT_framemesh"), "panel left")
        check(not hasattr(bpy.types, "FRAMEMESH_OT_render") and not hasattr(bpy.types, "FRAMEMESH_OT_network"), "operator left")
        check(not any(hasattr(bpy.types.Scene, a) for a in ("framemesh_price", "framemesh_url", "framemesh_network")), "props left")
        print("OK")
    finally:
        shutil.rmtree(work, ignore_errors=True)

try:
    main()
except BaseException as e:  # Blender -b exits 0 on script errors otherwise
    import traceback
    traceback.print_exc()
    print("FAIL:", repr(e))
    sys.exit(1)
