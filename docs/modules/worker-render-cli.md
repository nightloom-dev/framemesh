# Module worker: single-render entry (`render-cli.ts`)

Part of the `worker` module (`apps/worker/src/render-cli.ts`), ADR-0006: the Blender runner stays in `apps/worker`, the coordinator runs this entry as a child process (`apps/` modules do not import each other). Command: `node apps/worker/src/render-cli.ts`. On import the file runs nothing (`import.meta.main`).

## Request (stdin, one JSON)

Fields of the coordinator's `RenderRequest` (`refs.ts`), no others (an extra field — refusal): `scene`, `k` (from the scene start frame, `-f +k`), `seed` (0…2^31−1), `samples` (1…65536), `width`, `height` (up to `MAX_FRAME_PIXELS` pixels), `denoise` (boolean, required), `border?` (`min_x, max_x, min_y, max_y`, exactly four keys, per axis `0 ≤ min < 1` and `min < max ≤ 1 + 1/size` (a tile inside the frame with a half-pixel shift gives `max ≤ (edge+0.5)/size`, i.e. no more than half a pixel past 1; the bound is a pixel; otherwise `bad request`, Blender does not start)). Input over 4096 bytes — refusal before parsing. `scene` is a file name in `SCENES_DIR`: `[A-Za-z0-9_-]` as first character, then also `.`, up to 100 chars, no `/`, `\` or `..`; `SCENES_DIR` and `BLENDER_BIN` are absolute paths (Blender works with a temp directory as cwd; a relative path — `bad environment`). `.blend` is appended if missing (`neon-fiber-crystal` → `neon-fiber-crystal.blend`). The file is regular (`lstat`: neither link nor directory). The `upload` scene is the file `upload.blend` in the same directory; who puts it there is up to the caller.

## Output and codes

stdout — only PNG bytes (after `stripPng`, as for worker frames), code 0. Any failure: non-zero code, one fixed line on stderr (no path, no Blender output, no echo of the request), stdout empty.

| stderr | code | when |
| --- | --- | --- |
| `bad request` | 2 | not JSON, extra or wrong field, number out of range, bad border, input too big |
| `bad scene` | 2 | name fails the check, file missing or not regular |
| `bad environment` | 3 | no `BLENDER_BIN`/`SCENES_DIR`, `BLENDER_BIN` not executable, `RENDER_TIMEOUT_MS` out of range |
| `render failed` | 4 | Blender did not start, non-zero code, not exactly one output PNG, not a PNG, wrong size |
| `render timed out` | 5 | own time limit |
| `interrupted` | 6 | SIGTERM or SIGINT |

Success is decided not by Blender's code (a Python error in the expression leaves code 0) but by the file: exactly one `f_NNNN.png` that parses as a PNG of the needed size. For a tile the size is `round((max−min) × resolution)` per axis (with the half-pixel shift this is exactly 64×64).

## Environment and limits

The entry has no token, keys or network. Blender gets the same explicit list as the runner (`childEnv`): `PATH`, `HOME`=`TMPDIR`=temp directory, `LANG`; nothing else is inherited. The temp directory is `mkdtemp` in `TMPDIR` (`/tmp` by default) with prefix `fm-render-`, always removed: after success, error and signal (after a signal — once the Blender process has really gone). Time limit `DEFAULT_TIMEOUT_MS` = 60 s (SPEC 8.2), `RENDER_TIMEOUT_MS` changes it within 1000…300000. On the limit and on a signal the whole Blender process group is killed (`kill(-pid, SIGKILL)`). A signal while reading the request also ends the entry (`interrupted`), and a signal before the handler is installed (the first 150–300 ms after Node starts, longer under load) kills the process without an `interrupted` line. A cancel that arrives while the directory is being created is checked before Blender starts. If the entry is killed by SIGKILL: the limit timer dies with the entry, Blender (its own process group) runs without a limit until it finishes itself (a hung one — forever), and the `fm-render-*` temp directory stays. SIGKILL to the entry is not a backup way to stop.

## How the render is built

The shared step `renderFile` (`blender.ts`) — used by both the worker runner and this entry; `buildBlenderArgs` got `denoise?` and `border?`.
- Worker frame (neither option): expression and bytes as before. Control hashes of frame k=12, seed 7 before and after the change matched (live test). Since framemesh-hez.19 the hashes were re-recorded: the frame became RGB instead of RGBA with full alpha, pixels the same.
- Reference: `denoise: true` → `c.use_denoising=True;c.denoiser='OPENIMAGEDENOISE'`, `use_border=False`.
- Tile: `use_border=True; use_crop_to_border=True; border_min_x/max_x/min_y/max_y` = the given fractions; the half-pixel shift is already inside the fractions (coordinator `tileBorder`: `(x+0.5)/w` etc., see [scenes.md](scenes.md)), the entry does not recompute them. The tile is rendered at the full frame resolution and its spp, without denoise.
- Order: everything in `--python-expr`, `-t`, `-o`, `-F` come before `-f +k` (Blender ignores everything after `-f`). Each setting is named explicitly (seed, spp, denoise, resolution, border on/off): settings live in the process.

## What the caller must do

- Run the entry as a separate process; on cancel and on a hang send SIGTERM to the entry itself and wait for it to exit (code 6): it kills its own Blender group and removes the directory. Killing the entry's process group does not reach Blender (it has its own group), SIGKILL to the entry leaves Blender and the directory (see above). The safety net if the caller dies is the entry's own limit.
- Keep its own time limit slightly above the entry's own limit and cap the size of stdout it reads (reference and tile PNGs are tens of KB).
- Check the PNG with the contract's `decodePng` (as `verifyFrame` does) and the size: 128×72 for the reference, 64×64 for the tile.
- Log nothing from the entry's stdout/stderr except the fixed line; do not log the request (tile coordinates).

## Checked

Tests `render-cli.test.ts` (without Blender; a fake Blender records its arguments, the test checks that all request fields reached the expression; a fake Blender from a shell script: success, code 0 without a file, garbage, hang, SIGTERM/SIGINT; process pids checked after exit) and `render-cli.live.test.ts` (skipped without `BLENDER_BIN`): on the three demo scenes the 128×72 reference (16 spp, denoise) and the 64×64 tile from the entry give PASS to an honest worker frame (tile score 0.9989 / 0.9974 / 0.9997), upscale ×3 — `TILE_FAIL`. Time on a loaded laptop: reference 1.3–4.6 s, tile 0.9–2.9 s (whole process).
