# Module worker: Blender runner

Part of the `worker` module (`apps/worker/src/blender.ts`, `png.ts`, `apps/worker/Dockerfile`). SPEC §8.1, §8.2, §4.2.

## Command (`buildBlenderArgs`, pure function)

`-b --disable-autoexec <scene> --python-exit-code 1 --python-expr <...> -t 2 -o <dir>/f_#### -F PNG -f +<k>`. Settings (Cycles, CPU, seed, spp, resolution 100%, denoise and adaptive off) come before `-f`. The output is always an opaque 8-bit RGB PNG (`file_format='PNG'`, `color_mode='RGB'`, `color_depth='8'`, format first): an uploaded scene with `film_transparent` and RGBA would otherwise give a frame with alpha, which the contract's `decodePng` rejects (ADR-0009 item 4), and an honest worker would trip the CB. Launch is `spawn` with an argument array, no shell. Numbers (`k`, seed 0…2³¹−1, spp, resolution up to `MAX_FRAME_PIXELS`) are checked before the Python string is built. `-f +k` is a frame relative to the scene start (`frame_start + k`, as in the contract), so `upload` with any start renders the right frame; the output file is the only `f_*.png` in the job directory (zero or several = error). `use_file_extension=True` is in the expression: an uploaded scene with the option off would otherwise write `f_NNNN` without `.png`.

## Process

- Its own process group (`detached`), on timeout (60 s) and on `abort` — `kill(-pid, SIGKILL)`; the promise rejects at once; the directory is removed once the process has exited.
- Errors are short, no paths: `exited with code N`, `no single output frame`, `not a valid PNG`, `wrong size`, `timed out`.
- Output goes to `/tmp/job/<job_id>-<random>/` (`mkdtemp`; root checked via `lstat`: a real directory of the current user, mode forced to 0700, symlink — error; failure to create the root or directory — short `cannot create the job directory` without a path); `job_id` is checked against `[A-Za-z0-9_-]{1,64}`, the scene against `DEMO_SCENES` or `upload` before any path; the scene name comes from the list, not from the request. The directory is removed after the frame is read and on error.
- `upload` scene: `GET <coordinator>/api/jobs/<id>/scene` with `Bearer` (redirect — error) into `scene.blend` of the job directory, limit 25 MB (SPEC §8.3) by `content-length` and by stream.
- The PNG is returned without metadata: only `IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND` remain; pixels are the same.

## For the reference and tile (coordinator task)

The reference and tile render must match the worker's render in everything except resolution, spp and region. The common expression is `buildBlenderArgs` in `apps/worker/src/blender.ts`, copy its line whole, not from memory. Order: `import bpy;s=bpy.context.scene;c=s.cycles`; removal of all scene drivers and all its F-curves except color management (in the scene action, NLA tracks with nested meta strips, all slots); `s.render.engine='CYCLES';c.device='CPU';c.seed=S;c.use_animated_seed=False;c.samples=N;c.use_denoising=False;c.use_adaptive_sampling=False;s.render.resolution_x=W;s.render.resolution_y=H;s.render.resolution_percentage=100;s.render.use_border=False;s.render.use_file_extension=True`; forced `use_stamp`, `time_limit=0`, `use_compositing`, `use_sequencer`, `use_freestyle`, `use_multiview`, `use_layer_samples='IGNORE'` via `f=lambda o,n,v:hasattr(o,n) and setattr(o,n,v)`; `i=s.render.image_settings;i.file_format='PNG';i.color_mode='RGB';i.color_depth='8'`; flags `-b --disable-autoexec <scene> --python-exit-code 1 --python-expr <...> -t 2 -o <prefix>_#### -F PNG -f +<k>`. For the frame `use_border=False` (for the tile — `use_border` and `use_crop_to_border`, see `scenes.md`). The seed must be in 0…2^31−1: otherwise the worker answers `frame_error` (`bad seed`).

## Uploaded scene settings the expression turns off (framemesh-hez.22, hez.24)

The reference and tile go through `render-cli.ts` → `renderFile` → the same `buildBlenderArgs`: the expression is shared by worker, reference and tile. Forced (each via `hasattr`: on another engine or build the attribute may be missing, no exception): `render.use_stamp=False` (the stamp is baked into pixels and carries render time), `cycles.time_limit=0` (otherwise the sample count depends on machine speed), `render.use_compositing=False`, `render.use_sequencer=False`, `render.use_freestyle=False` (lines in pixels), `render.use_multiview=False` (separate view files: "no single output frame"), `cycles.use_layer_samples='IGNORE'` (otherwise `view_layer.samples` silently overrides spp).

**Animation and drivers.** A key or driver on the scene brings a value back at render time (simple drivers bypass `--disable-autoexec`). A list of forbidden paths is never complete, so before applying settings the expression removes **all** scene drivers and all its F-curves except color management curves (`view_settings.*`, `display_settings.*`): a driver variable can read a setting that differs between frame and tile (`render.use_border`). Walked: the scene action, NLA strip actions (metas nested, recursive), all slots (`layers → strips → channelbags`). Animation on the scene itself is not played, values stay as at load; color management keys stay; keys of other blocks are untouched, except an action shared with the scene (curves of all slots are removed). Drivers of other blocks (all `bpy.data` collections, nested `node_tree`, shape keys) are removed if the variable's path leads to a scene property, not by path text: SINGLE_PROP is resolved with `id.path_resolve(path, False)` (this also catches a bypass via a custom pointer property to the scene), CONTEXT_PROP — from the active scene or view layer; if the found property's `id_data` is a `Scene` → remove. Exception: `frame_current` and `frame_float` of the scene itself (equal for frame, reference, tile). An unresolvable path is left alone. A driver that reads another object (a rig) stays.

**`--python-exit-code 1`** comes before `--python-expr`: an error in the expression fails the render (`blender exited with code 1`) instead of rendering with half the settings. The `hasattr` guard silently skips a renamed attribute (with a new Blender version this must be checked separately).

**Limitation:** uploaded scenes render without the compositor and sequencer (lead's decision): nodes in pixels behave differently on the 128 px reference, frame and tile. The live test `blender.honest.live.test.ts` (frame 192×192, reference 128, tile 64 from border) compares bytes of frame, reference and tile with a control scene for each case (stamp, time limit, compositor, sequencer, keys and drivers, freestyle, multiview, layer samples, world and material drivers).

## Sandbox

Here: Blender's environment is an explicit list `PATH`, `HOME`=`TMPDIR`=job directory, `LANG`; the worker token and node address do not get in; `cwd` is the job directory. Behind the container (compose in `infra/` unchanged): read-only root and tmpfs `/tmp`, memory and CPU limits, no internet access, non-root user (`USER worker` in the Dockerfile, uid 10001), healthcheck. Blender in the Dockerfile is a blender.org archive, sha256 pinned; the image was not built on this machine.

## Checked live (Blender 4.5.17)

Frame k=12 at `DEMO_SCENES` size and spp, one process at a time: neon 3.3 s, loft 4.2 s, rover 4.7 s (whole process). Same seed twice: same bytes. `verifyFrame` against reference 128×72, 16 spp + denoise: PASS, SSIM 0.88 / 0.92 / 0.94. The tile was cropped from the frame itself (border-tile rendering is the coordinator's task). Tests `blender.live.test.ts` and `blender.opaque.live.test.ts` (a scene with transparent film, RGBA 8 and 16 bit → RGB 8 bit, only IHDR/IDAT/IEND) are skipped without `BLENDER_BIN`.

Input for a single render (reference, tile) over this runner: [worker-render-cli.md](worker-render-cli.md).

## Blender 4.5.17 probe

Measurements, argument order, PNG chunks, single-process traps: [worker-blender-probe.md](worker-blender-probe.md). Raw Blender PNGs differ at one seed (`tEXt` has render time): same bytes only after `stripPng`.
