bl_info = {
    "name": "FrameMesh",
    "author": "FrameMesh",
    "version": (0, 2, 0),
    "blender": (4, 5, 0),
    "location": "Properties > Render > FrameMesh",
    "description": "Render the scene on FrameMesh (SPEC 8.5)",
    "category": "Render",
}

import http.client  # noqa: E402
import io  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import shutil  # noqa: E402
import tempfile  # noqa: E402
import time  # noqa: E402
import urllib.error  # noqa: E402
import urllib.request  # noqa: E402
import uuid  # noqa: E402
import zipfile  # noqa: E402
import zlib  # noqa: E402
import decimal  # noqa: E402

import bpy  # noqa: E402

SHANNONS_PER_CKB = 100_000_000
# the coordinator has the final say on limits (price, frames, samples, size): its 400 text is shown as is
MAX_UNZIPPED_BYTES = 1024**3
HTTP_TIMEOUT_S = 30  # per request; the upload and the zip get UPLOAD_TIMEOUT_S
UPLOAD_TIMEOUT_S = 300
POLL_INTERVAL_S = 1.0
JOB_DEADLINE_S = 3600


class FrameMeshError(Exception):
    pass


def price_to_shannons(text):
    """CKB string -> integer shannons, no float, no rounding. FrameMeshError on junk."""
    bad = FrameMeshError("Price must be a positive number of CKB with at most 8 decimals, e.g. 0.15")
    try:
        ckb = decimal.Decimal(text.strip())
        if not ckb.is_finite() or ckb.as_tuple().exponent < -8:
            raise bad
        shannons = ckb.scaleb(8)
        if shannons != shannons.to_integral_value() or shannons < 1:
            raise bad
        return int(shannons)
    except (decimal.DecimalException, AttributeError):
        raise bad


def _request(req, timeout, limit=None):
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = r.read(limit + 1) if limit else r.read()
        if limit and len(data) > limit:
            raise FrameMeshError(f"answer is larger than {limit} bytes, refusing")
        return data
    except urllib.error.HTTPError as e:
        body = e.read()
        try:
            msg = json.loads(body)["error"]
        except Exception:
            msg = body[:200].decode("utf-8", "replace")
        raise FrameMeshError(f"coordinator answered {e.code}: {msg}")
    except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
        raise FrameMeshError(f"coordinator unreachable: {getattr(e, 'reason', e)}")


def _json(req, timeout, *keys, shape=None):
    """Parsed JSON answer; keys must exist, shape(d) (if given) parses it. A non-coordinator URL gives a readable error."""
    try:
        d = json.loads(_request(req, timeout))
        for k in keys:
            d[k]
        return shape(d) if shape else d
    except (ValueError, KeyError, TypeError):
        raise FrameMeshError("answer is not from a FrameMesh coordinator, check the URL")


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
    ready = _json(base + "/api/network", HTTP_TIMEOUT_S, shape=lambda d: [bool(c["ready"]) for c in d["channels"]])
    return f"{sum(ready)}/{len(ready)} channels ready"


# 400 text starts with / names the field -> where it lives in Blender (limits come from the server, not from here)
HINTS = (
    ("spp", lambda f: f"the scene has {f['spp']} Cycles samples (Render Properties \u2192 Sampling \u2192 Render \u2192 Max Samples; switch Render Engine to Cycles to see it)"),
    ("frames", lambda f: f"the scene has {f['frames']} frames (Output Properties \u2192 Frame Range)"),
    ("price", lambda f: f"the price is {format(decimal.Decimal(f['price']).scaleb(-8).normalize(), 'f')} CKB per frame (Render Properties \u2192 FrameMesh \u2192 Price per frame)"),
    ("resolution", lambda f: f"the render size is {f['width']}\u00d7{f['height']} (Output Properties \u2192 Format \u2192 Resolution X/Y and %)"),
    ("width and height", lambda f: f"the render size is {f['width']}\u00d7{f['height']} (Output Properties \u2192 Format \u2192 Resolution X/Y and %)"),
)


def with_hint(e, fields):
    """FrameMeshError of a 400 that names a field we sent: the server text stays first, a Blender hint follows."""
    prefix = "coordinator answered 400: "
    msg = str(e)
    if msg.startswith(prefix):
        for key, hint in HINTS:
            if msg[len(prefix):].startswith(key):
                return FrameMeshError(f"{msg} \u2014 {hint(fields)}")
    return e


def render_job(base, scene, price, outdir, say=lambda m: None):
    """Upload the scene, wait for the job, unpack output.zip PNGs into outdir. Returns the file names."""
    if scene.frame_step != 1:
        raise FrameMeshError("Frame step must be 1")
    frames = scene.frame_end - scene.frame_start + 1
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
    try:
        job_id = _json(req, UPLOAD_TIMEOUT_S, "job_id")["job_id"]
    except FrameMeshError as e:
        raise with_hint(e, fields)
    say(f"job {job_id} created")
    # ponytail: synchronous poll blocks the Blender UI for the whole job; upgrade: modal operator + timer
    deadline = time.monotonic() + JOB_DEADLINE_S
    while True:
        status = _json(f"{base}/api/jobs/{job_id}", HTTP_TIMEOUT_S, "status")["status"]
        if status == "done":
            break
        if status in ("failed", "cancelled"):
            raise FrameMeshError(f"job {job_id} {status}")
        if time.monotonic() > deadline:
            raise FrameMeshError(f"job {job_id} did not finish in {JOB_DEADLINE_S}s")
        time.sleep(POLL_INTERVAL_S)
    data = _request(f"{base}/api/jobs/{job_id}/output.zip", UPLOAD_TIMEOUT_S, MAX_UNZIPPED_BYTES)
    os.makedirs(outdir, exist_ok=True)
    names = []
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            if sum(i.file_size for i in zf.infolist()) > MAX_UNZIPPED_BYTES:
                raise FrameMeshError("output.zip unpacks to more than 1 GiB, refusing")
            for info in zf.infolist():
                name = os.path.basename(info.filename)  # no path from the server is trusted
                if name.lower().endswith(".png"):
                    # stream (memory stays bounded) into a temp name, rename only on success
                    tmp_png = os.path.join(outdir, f".{name}.{uuid.uuid4().hex}.tmp")
                    try:
                        with zf.open(info) as src, open(tmp_png, "wb") as out:
                            shutil.copyfileobj(src, out)
                        os.replace(tmp_png, os.path.join(outdir, name))
                    finally:
                        if os.path.exists(tmp_png):
                            os.remove(tmp_png)
                    names.append(name)
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError, zlib.error, EOFError) as e:
        raise FrameMeshError(f"output.zip is broken or unsupported: {e}")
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
        except FrameMeshError as e:
            self.report({"ERROR"}, f"FrameMesh: {e}")
            return {"CANCELLED"}
        self.report({"INFO"}, f"FrameMesh: {len(names)} frames saved")
        refresh_network(scene, self)  # a failure here is only a warning, the render is done
        return {"FINISHED"}


def refresh_network(scene, op):
    try:
        scene.framemesh_network = network_summary(scene.framemesh_url.rstrip("/"))
    except FrameMeshError as e:
        scene.framemesh_network = "unknown"
        op.report({"WARNING"}, f"FrameMesh: network status: {e}")


class FRAMEMESH_OT_network(bpy.types.Operator):
    bl_idname = "framemesh.network"
    bl_label = "Check network"

    def execute(self, context):
        refresh_network(context.scene, self)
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
        row = self.layout.row()
        row.label(text="Channels: " + (scene.framemesh_network or "not checked"))
        row.operator(FRAMEMESH_OT_network.bl_idname)


_classes = (FRAMEMESH_OT_render, FRAMEMESH_OT_network, RENDER_PT_framemesh)


def register():
    bpy.types.Scene.framemesh_url = bpy.props.StringProperty(
        name="Coordinator URL", default="http://localhost:8080")
    bpy.types.Scene.framemesh_price = bpy.props.StringProperty(
        name="Price per frame (CKB)", default="0.15")
    bpy.types.Scene.framemesh_network = bpy.props.StringProperty(name="Channel status")
    for c in _classes:
        bpy.utils.register_class(c)


def unregister():
    for c in reversed(_classes):
        bpy.utils.unregister_class(c)
    del bpy.types.Scene.framemesh_network
    del bpy.types.Scene.framemesh_price
    del bpy.types.Scene.framemesh_url
