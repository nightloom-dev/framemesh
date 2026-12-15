# Module addon

- Owner: naezo (see OWNERS)
- Paths: addon/
- Contracts: docs/architecture/contracts/protocol.md
- Related ADRs: ADR-0003, ADR-0009 (fields `width`, `height`, `spp` in `POST /api/jobs`)

## Purpose

Blender Add-on (SPEC §8.5): a thin `urllib` client, panel Render Properties → FrameMesh.

## Public API

- Install: Blender → Edit → Preferences → Add-ons → Install from Disk → `addon/framemesh_addon.py` → enable.
- Panel `RENDER_PT_framemesh` (Render Properties → FrameMesh). Scene settings: `framemesh_url`
  (default `http://localhost:8080`), `framemesh_price` — a string in CKB (default `0.15`),
  converted to integer shannons with `Decimal` (1 CKB = 10^8; not float, not IntProperty: the limit is 2^31).
- Operator `framemesh.render`: saves a copy of the .blend, multipart `POST /api/jobs` (`blend`, `frames` from the
  scene range, `price`, `width`/`height` with `resolution_percentage` applied, `spp` = `cycles.samples`),
  polls `GET /api/jobs/:id` until `done`, downloads `output.zip`, puts the PNGs in `scene.render.filepath`
  (as a directory). The frame step must be 1 (frame = `frame_start + k`). After the render and on the
  `framemesh.network` button ("Check network") the channel status from `GET /api/network` is written to the scene property
  `framemesh_network` and shown in the panel (draw makes no network calls); a status failure (including an unexpected response shape, for example
  `channels: [1]`) is only a WARNING. If the coordinator is unreachable, on an HTTP error
  (the `ApiError.error` text), `failed`/`cancelled`, or a bad price: `report({'ERROR'})` and `{'CANCELLED'}`.
  Polling is synchronous: the UI blocks for the duration of the job (`# ponytail:` in the code; upgrade: modal + timer).
- The coordinator sets the limits, the add-on does not duplicate them: on an uploaded scene spp ≤ 256, frames ≤ 48, price ≤ 10 CKB
  per frame, width ≥ 128, height ≥ 64 (`upload.ts`, `server.ts`). A scene outside the limits (for example a factory scene
  with many frames) gets 400, the add-on shows the server's error text as is; if the 400 names a sent field (`spp`, `frames`, `price`, size), the server text is followed by " — " and a hint: the current value and where to change it in Blender (the `HINTS` table; it holds no limits).
  An unknown 400 text gets no hint. The install steps and the stand limits are shown by /guide.
- Dependencies: stdlib and `bpy` only.

## Depends on

coordinator HTTP (`/api/jobs`, `/api/jobs/:id`, `/api/jobs/:id/output.zip`, `/api/network`).

## Notes for the worker

Registration probe (framemesh-f9q.4, 2026-12-13 UTC):
- Blender 4.5.17 LTS (linux x64), `~/.cache/framemesh/blender/blender-4.5.17-linux-x64/blender`;
  tarball: https://download.blender.org/release/Blender4.5/blender-4.5.17-linux-x64.tar.xz (outside the repo).
- Test (replaced test_register.py): `blender -b --factory-startup -t 2 --python addon/test_render.py`, ~2 s, the add-on is installed into a temporary `BLENDER_USER_SCRIPTS` (the test sets it itself).
  It installs the add-on with `addon_install` + `addon_utils.enable`, starts a mock coordinator (http.server in a thread),
  checks the multipart, the PNG, the channel, and that the operator and properties disappear after disabling. Error cases:
  bad price, frame step ≠ 1, 400 from `/api/jobs`, 404 from `output.zip`, `failed` and `cancelled`, 503 from
  `/api/network` and a response with `channels: [1]`/`null` (render FINISHED + WARNING), a broken zip entry,
  an unreachable coordinator. `output.zip` is read up to 1 GiB; zipfile errors are `FrameMeshError`. Prints `OK` / `FAIL: ...`, exit code 0 / 1.
  The user's own Blender install is not touched.
- eslint does not check Python files: the only check is running Blender.
