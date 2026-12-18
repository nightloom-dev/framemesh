# ADR-0009: protocol v0.1 contract: additions after the first live stand

- Status: accepted
- Date: 2026-12-14
- Machine/author: naezo (protocol module); agreed with unwinned in threads framemesh-wisp-aaq, -0nh, -pak, -c7y, -ten
- Tasks: framemesh-920.16, framemesh-920.53

## Context

The neighbour machine (unwinned) built coordinator and worker against contract v0 (ADR-0005) and ran Studio on a real coordinator.
Found: the worker has no source for the frame price in `new_invoice`; only the worker knows render and encryption time;
`decodePng` accepted PNGs with trailing data after `IEND` and with two `IHDR` (the frame passed the check and got paid, but ffmpeg
failed on it); `.blend` upload needs resolution and spp; the "Live Pudge Testnet" badge lit up on a substituted network too;
nothing guards the `@framemesh/fnn/fixtures` entry (FakeFnn) from production code.

## Decision

1. `AssignMessage.price?: Shannons`: the frame invoice amount. `FrameReadyMessage.render_ms?`, `encrypt_ms?`:
   worker timings for `FrameMetrics`. Fields are optional so landing does not break other modules' builds;
   `isWorkerMessage` checks them when present (finite numbers ≥ 0). Senders always fill them.
2. `NetworkInfo.simulated?: boolean`: `true` when the Fiber network is substituted (local stand); Studio then does not
   show "Live Pudge Testnet".
3. Multipart `POST /api/jobs`: besides `blend`, `frames`, `price`, optional `width`, `height`, `spp`
   (coordinator defaults: 384×216, 16 spp; width ≥ `REF_WIDTH`, height ≥ `TILE_SIZE`, area ≤ `MAX_FRAME_PIXELS`).
4. `decodePng` is strict: first chunk is `IHDR`, one `IHDR`, its compression and filter methods are 0, no chunk
   runs past the data end, every chunk CRC is valid, `IDAT` chunks are consecutive, `IEND` is empty with no bytes
   after it; chunks are only `IHDR IDAT IEND` (exactly what Blender writes after the worker's `stripPng`; reference renders go
   through it too). Everything else is rejected: APNG, colour chunks, `PLTE` and `tRNS` (the decoder ignores palettes, and
   browsers apply `tRNS` to RGB too), `eXIf` (the Orientation tag rotates the frame in browsers and ffmpeg), `pHYs`
   (stretches video), text. A frame with transparency (any alpha below max) is rejected: Studio draws
   it on black, ffmpeg drops alpha; no single luminance formula fits both views. The one goal: whatever
   passes the check, browser and ffmpeg show the same. Otherwise an exception; under the "who is at fault" rule a worker's
   frame gets `SSIM_FAIL`, a bad reference render throws. Consequence for the worker: render
   opaque (`color_mode='RGB'`), otherwise a scene with transparent film makes an honest frame invalid.
5. INV-9 extended: production code does not import packages' `fixtures.ts` and `fake*.ts` (same depcruise rule).
6. ADR-0005 moves to `accepted` (approve unwinned 2026-12-13 20:56Z).
7. `/replay/index.json` gets optional `outputs: {"<run>": ["mp4", "zip"]}`: which result files
   a recording has; written by `scripts/export-replay.ts`. Web reads `output.mp4` and `output.zip` availability from here:
   probing a missing file on a real server gives a 404 and a Console error (AC-28; found on
   the first public stand, the local preview served a placeholder). No field or no entry in it means no files.

## Alternatives

- Mandatory fields right away: rejected; types and guard would break the neighbour's build and stand on landing.
- Cut PNG at `IEND` in each consumer (coordinator, Studio): rejected; three places instead of one, and
  it does not fix the frame check.
- An `output.mp4` availability flag in `JobInfo`: not introduced; Studio gets by with `preload="none"` and error handling.

## Consequences

Neighbour: send `price` in `assign` and timings in `frame_ready`, `simulated: true` on the local stand; then the
lead adds `price` to the `assign` fixture. The `ASSUMPTIONS.md` line on multipart fields is on unwinned.
