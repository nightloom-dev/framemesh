bl_info = {
    "name": "FrameMesh",
    "author": "FrameMesh",
    "version": (0, 2, 0),
    "blender": (4, 5, 0),
    "location": "Properties > Render > FrameMesh",
    "description": "Render the scene on FrameMesh (SPEC 8.5)",
    "category": "Render",
}

import json  # noqa: E402
import os  # noqa: E402
import tempfile  # noqa: E402
import time  # noqa: E402
import urllib.error  # noqa: E402
import urllib.request  # noqa: E402
import uuid  # noqa: E402
import zipfile  # noqa: E402
from decimal import Decimal, InvalidOperation  # noqa: E402

import bpy  # noqa: E402

SHANNONS_PER_CKB = 100_000_000
MAX_PRICE_SHANNONS = 2**53 - 1  # coordinator takes Number.isSafeInteger
HTTP_TIMEOUT_S = 30  # per request; the upload and the zip get UPLOAD_TIMEOUT_S
UPLOAD_TIMEOUT_S = 300
POLL_INTERVAL_S = 1.0
JOB_DEADLINE_S = 3600


class FrameMeshError(Exception):
    pass


def price_to_shannons(text):
    """CKB string -> integer shannons, no float. FrameMeshError on junk."""
    try:
        ckb = Decimal(text.strip())
    except (InvalidOperation, AttributeError):
        raise FrameMeshError("Price must be a number in CKB, e.g. 0.15")
    shannons = ckb * SHANNONS_PER_CKB
    if not ckb.is_finite() or shannons != shannons.to_integral_value():
        raise FrameMeshError("Price has more than 8 decimal places or is not finite")
    if not 1 <= shannons <= MAX_PRICE_SHANNONS:
        raise FrameMeshError("Price is out of range")
    return int(shannons)


def _request(req, timeout):
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        body = e.read()
        try:
            msg = json.loads(body)["error"]
        except Exception:
            msg = body[:200].decode("utf-8", "replace")
        raise FrameMeshError(f"coordinator answered {e.code}: {msg}")
    except (urllib.error.URLError, OSError) as e:
        raise FrameMeshError(f"coordinator unreachable: {getattr(e, 'reason', e)}")


def _get_json(base, path):
    return json.loads(_request(base + path, HTTP_TIMEOUT_S)[1])


def multipart(fields, filename, blend):
    boundary = uuid.uuid4().hex
    out = []
    for k, v in fields.items():
        out.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    out.append(f'--{boundary}\r\nContent-Disposition: form-data; name="blend"; filename="{filename}"\r\n'
               "Content-Type: application/octet-stream\r\n\r\n".encode())
    out += [blend, f"\r\n--{boundary}--\r\n".encode()]
    return b"".join(out), f"multipart/form-data; boundary={boundary}"


def network_summary(base):
    ch = _get_json(base, "/api/network")["channels"]
    return f"{sum(1 for c in ch if c['ready'])}/{len(ch)} channels ready"


def render_job(base, scene, price, outdir, say=lambda m: None):
    """Upload the scene, wait for the job, unpack output.zip PNGs into outdir. Returns the file names."""
    frames = len(range(scene.frame_start, scene.frame_end + 1, scene.frame_step))
    r = scene.render
    fields = {"frames": frames, "price": price,
              "width": r.resolution_x * r.resolution_percentage // 100,
              "height": r.resolution_y * r.resolution_percentage // 100,
              "spp": scene.cycles.samples}
    with tempfile.TemporaryDirectory() as tmp:
        blend_path = os.path.join(tmp, "scene.blend")
        bpy.ops.wm.save_as_mainfile(filepath=blend_path, copy=True)
        with open(blend_path, "rb") as f:
            body, ctype = multipart(fields, "scene.blend", f.read())
    req = urllib.request.Request(base + "/api/jobs", data=body, headers={"Content-Type": ctype}, method="POST")
    job_id = json.loads(_request(req, UPLOAD_TIMEOUT_S)[1])["job_id"]
    say(f"job {job_id} created")
    # ponytail: synchronous poll blocks the Blender UI for the whole job; upgrade: modal operator + timer
    deadline = time.monotonic() + JOB_DEADLINE_S
    while True:
        status = _get_json(base, f"/api/jobs/{job_id}")["status"]
        if status == "done":
            break
        if status in ("failed", "cancelled"):
            raise FrameMeshError(f"job {job_id} {status}")
        if time.monotonic() > deadline:
            raise FrameMeshError(f"job {job_id} did not finish in {JOB_DEADLINE_S}s")
        time.sleep(POLL_INTERVAL_S)
    data = _request(f"{base}/api/jobs/{job_id}/output.zip", UPLOAD_TIMEOUT_S)[1]
    os.makedirs(outdir, exist_ok=True)
    names = []
    with tempfile.TemporaryFile() as z:
        z.write(data)
        with zipfile.ZipFile(z) as zf:
            for info in zf.infolist():
                name = os.path.basename(info.filename)  # no path from the server is trusted
                if name.lower().endswith(".png"):
                    with open(os.path.join(outdir, name), "wb") as out:
                        out.write(zf.read(info))
                    names.append(name)
    if not names:
        raise FrameMeshError("output.zip has no PNG")
    return names


class FRAMEMESH_OT_render(bpy.types.Operator):
    bl_idname = "framemesh.render"
    bl_label = "Render on FrameMesh"

    def execute(self, context):
        scene = context.scene
        base = scene.framemesh_url.rstrip("/")
        try:
            price = price_to_shannons(scene.framemesh_price)
            say = lambda m: self.report({"INFO"}, "FrameMesh: " + m)  # noqa: E731
            names = render_job(base, scene, price, bpy.path.abspath(scene.render.filepath), say)
            self.report({"INFO"}, f"FrameMesh: {len(names)} frames saved; {network_summary(base)}")
        except FrameMeshError as e:
            self.report({"ERROR"}, f"FrameMesh: {e}")
            return {"CANCELLED"}
        return {"FINISHED"}


class RENDER_PT_framemesh(bpy.types.Panel):
    bl_idname = "RENDER_PT_framemesh"
    bl_label = "FrameMesh"
    bl_space_type = "PROPERTIES"
    bl_region_type = "WINDOW"
    bl_context = "render"

    def draw(self, context):
        scene = context.scene
        self.layout.prop(scene, "framemesh_url")
        self.layout.prop(scene, "framemesh_price")
        self.layout.operator(FRAMEMESH_OT_render.bl_idname)


_classes = (FRAMEMESH_OT_render, RENDER_PT_framemesh)


def register():
    bpy.types.Scene.framemesh_url = bpy.props.StringProperty(
        name="Coordinator URL", default="http://localhost:8080")
    bpy.types.Scene.framemesh_price = bpy.props.StringProperty(
        name="Price per frame (CKB)", default="0.15")
    for c in _classes:
        bpy.utils.register_class(c)


def unregister():
    for c in reversed(_classes):
        bpy.utils.unregister_class(c)
    del bpy.types.Scene.framemesh_price
    del bpy.types.Scene.framemesh_url
