# coordinator — references and tiles (framemesh-920.21)

`apps/coordinator/src/refs.ts`: `createReferences(opts)` gives one object for both ports: `references.prepare(job_id, k)`
(core, [coordinator.md](coordinator.md)) and `FrameReferences.get(job_id, k)` (payment agent and HTTP,
[coordinator-payments.md](coordinator-payments.md)). Rendering is behind `SceneRenderer`; Blender is not run here.

## Render interface

`SceneRenderer.render(req): Promise<Uint8Array>` (PNG). `RenderRequest`: `scene` (demo id or `upload`), `k` (from
the scene's start frame, `-f +k`), `seed` (= job seed + k), `samples`, `width`, `height`, `denoise`, `border?`
(`min_x, max_x, min_y, max_y`, fractions from the bottom left corner). Adaptive sampling is always off; the implementation must
build it exactly like the worker ([worker-blender.md](worker-blender.md), `use_animated_seed=False`).

## What prepare does

0. Frame size: width ≥ `REF_WIDTH` (128), height ≥ 64, sides ≤ 8192 (the contract decoder limit), pixels ≤ `MAX_FRAME_PIXELS`; otherwise refusal (`verifyFrame` answers
   `SSIM_FAIL` for a frame smaller than the reference — an honest worker would be banned).
1. Reference: width 128, height by frame proportion (`round(128*h/w)`, 128×72 for 16:9; SPEC §5.1), `REF_SPP` 16,
   `denoise: true`, no border.
2. Output check by the contract's `decodePng` (same as `verifyFrame`): `prepare` rejects a palette, truncated, wrong
   chunk type or wrong size PNG; the tile is exactly 64×64.
3. Tile choice from the reference (SPEC §4.1), in one synchronous step after the reference render: candidates — `randomInt` (only
   it; `crypto.randomInt` by default), only unused positions; for each — the variance of 8-bit luma
   (BT.601) of the reference pixels under the tile rectangle (scale 128/w). The first with variance ≥
   `TILE_VARIANCE_MIN` = 16(to calibrate) is taken; after `TILE_CANDIDATES` = 32 without one — the most textured drawn
   (a textureless frame does not fail). The position is reserved at once: overlapping attempts never share a tile.
   On the contract vectors (references 128×72, step 4 px): min / p10 / median / max variance: neon 0.2 / 611 / 5935 /
   10653; loft 0.2 / 65 / 175 / 1660; rover 0.7 / 195 / 726 / 2805; below 16 — 3.8 % / 5.6 % / 0.9 % of positions.
4. Tile: 64×64 at the chosen point (x, y) from the top left corner, job spp, `denoise: false`, frame seed, `border` with
   a half-pixel shift: `min_x=(x+0.5)/w`, `max_x=(x+64+0.5)/w`, `min_y=(h−y−64+0.5)/h`, `max_y=(h−y+0.5)/h`
   (scenes.md, "border tile probe").
Two renders run sequentially. Unknown job or exhausted positions — refusal with a clear error.

## Attempts

Each `prepare` call is a new attempt for the frame (including a repeat after a pause). The point differs from all
earlier attempts of this (job, k): a frame reassigned after a ban gets a new tile. The material replaces the previous one only
if the attempt chose its tile later than the accepted one; a render failure leaves nothing; the accepted material stays.

Attempt order is the order `prepare` started (number taken before the first render): a slow old attempt (abandoned slot) never replaces a later one's, so a repeated read after PASS returns the paid attempt's tile (test at the wrapper junction in `server.test.ts`).

`get` reads the current attempt synchronously at call time (before any `await`), so the HTTP snapshot at `frame_paid` is not
swapped by the next `prepare`. Without `prepare`, after `forget` or for an unknown job — refusal.

## Secrecy

Coordinates and reference bytes live only in the module and the `FrameRefs` from `get`; the module logs nothing.
The test `tile coordinates and reference bytes reach no worker message ... (AC-6)` runs the real core with a fake
renderer: the key set of every worker message and event before `frame_paid` equals the contract fixtures' set
(`job_state` — a subset); the second net checks values: tile `"x"/"y"` (all attempts), border fractions, `tile_png/ref_png`, the start of base64 PNG.

## Memory

Frame material: reference (≈10–30 KB PNG) + tile (≤16 KB) in base64, ~50 KB; a job of 48 frames — 2–3 MB.
`forget(job_id)` frees everything; the entry point calls it at job end (`done|failed|cancelled`
and payments are over).

## What to wire

- Entry point: `createReferences({ renderer, jobs, customMaxRes })`; `jobs(id)` returns `{scene, spp, res, seed}` from
  `JobSpec` (the job is known before `submit`); one object serves `ports.references` and the payment agent's `refs`; `forget` on
  completion. `customMaxRes` (CUSTOM_MAX_RES) is checked at creation: not above `MAX_FRAME_PIXELS`.
- `SceneRenderer` on Blender: `blender-renderer.ts`, `createBlenderRenderer({ entry, blenderBin, scenesDir, ... })` (ADR-0006).

## Blender adapter (framemesh-920.30)

Runs the worker entry `node <entry>` as a child process (`apps/worker/src/render-cli.ts`, a file checked at creation; nothing imported from `apps/worker`). The request is JSON on stdin only (`RenderRequest` fields, nothing on the command line), PNG comes from stdout.
- The child's environment is explicit: `PATH`, `BLENDER_BIN`, `SCENES_DIR`, `RENDER_TIMEOUT_MS`, `TMPDIR`; no node addresses or worker tokens.
- One render at a time (promise chain); a cancelled queued one does not start. The queue is bounded: at 32 waiting, a new request is rejected at once (`render queue full`), preparation fails, the frame returns to the engine queue (cancelling waiting renders at job end is a separate task). `render(req, signal?)`: cancel = SIGTERM.
- Own limit = entry limit + 5 s (`limitMs`). On limit, cancel or size excess: SIGTERM to the entry and wait for exit (the entry stops Blender); SIGKILL only if the entry has not exited within `termWaitMs` (10 s), logged (Blender may remain).
- Response limit: `height*(width*4+1)*1.01 + 1 KB` by result size (tile — by the frame box); larger — the child is stopped, the render rejected. It fits an 8-bit PNG: a 16-bit scene (twice the data) usually does not fit and is rejected.
- Success = `decodePng` plus size (frame, 128×72 reference or 64×64 tile), not exit code. Non-zero code: error `render failed`; the entry's stderr line goes only to the log (not to workers or browser).
- `main.ts` start checks: `BLENDER_BIN` is an executable file, `SCENES_DIR` an existing directory, the render entry an existing file; otherwise an error with the variable name (no path).
- Configuration: `SCENES_DIR` (absolute, required), `BLENDER_BIN`, `RENDER_TIMEOUT_MS` (1000…300000), `RENDER_CLI` (entry path; by default the sources next to it, set it in the image).
- `main.ts`: `createReferences` + the adapter instead of a stub. The server calls `jobCreated(id, spec)` before `submit` and `refsKeepMs` (10 min) after the job ends — `jobForgotten(id)` (where `forget` is) and cleans its refs (margin for in-flight payments and the browser's last reads). The refs read retry limit follows the server clock. After `forget` a refs read is a plain 404.
- Live tests (`blender-renderer.live.test.ts`, skipped without `BLENDER_BIN`): PASS of an honest frame on three scenes, upscale fails (neon — `TILE_FAIL`, loft — `SSIM_FAIL` before the tile); a 2-frame job: real server, core, payment agent, references, Blender and worker process; fake — the Fiber network (`FakeFnn`) and a thin JSON-RPC over it for the worker's node.

## Render cancellation (framemesh-920.39)

Each job in `createReferences` has its own `AbortSignal`, passed to every `render(req, signal)`. It is aborted by `abort(job)` — the server calls it through `jobEnded` on `job_state` `done|failed|cancelled` (including cancel from the queue) and `forget`. The adapter removes a waiting aborted render at once (it does not start or count toward the 32 limit); a running one gets the usual SIGTERM. `prepare` of an aborted job ends without error or log entry: for a stopped job the engine discards the result (slot released), no reissue; `core.ts` is unchanged. Prepared and paid refs are read as before until `refsKeepMs`.
