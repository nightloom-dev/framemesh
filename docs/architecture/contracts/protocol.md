# Contract `@framemesh/protocol` v0

ADR-0005, ADR-0009, ADR-0015. Owner: naezo; a change of exports needs an ADR by naezo and the approval of unwinned.
Wire types are in `packages/protocol/src/types.ts`, constants in `src/constants.ts` (they are the contract; this
file is a summary).

## Formats (SPEC §4.7)

| What | Format |
| --- | --- |
| `key` = `preimage`, `payment_hash`, `nonce`, `node_id`, `tx_hash`, `channel_id` | `Hex`: `0x` + lower case |
| prices, balances, fees | `Shannons`: an integer JSON number |
| `job_id` | `[A-Za-z0-9_-]{1,64}` |
| `k` | frame index in the job, from 0; the Blender frame is the scene's `frame_start` + `k` |
| `aad` | UTF-8 `<job_id>:<k>:<worker_node_id>`, `k` in decimal |
| invoice `description` | `<job_id>:<k>` |
| blob `PUT/GET /api/frames/:job/:k` | `ct‖tag`, `application/octet-stream`, length = PNG + 16 |
| frame attempt | `GET /api/frames/:job/:k?h=<payment_hash>` and `GET /api/jobs/:id/refs/:k?h=<payment_hash>`: the blob and refs of exactly this attempt (after a CB the frame is reassigned); without `h`, the last attempt |
| worker token | WS: field `token` in `hello`; HTTP: `Authorization: Bearer <token>` |
| WS | text JSON frames with a `type` field; job events also carry `ts` (ms since the epoch) |
| `assign.price` | optional: the amount of the frame's invoice (`Shannons`); the coordinator always sends it, without the field the worker uses its own setting |
| `frame_ready.render_ms`, `encrypt_ms` | optional: the worker's measurements, ms (finite numbers ≥ 0); they go to `FrameMetrics`; without the field the record holds 0 ("not measured") |
| `POST /api/jobs` multipart | `blend` (the file), `frames`, `price` and the optional `width`, `height`, `spp` (coordinator defaults: 384×216, 16 spp) |
| `NetworkInfo.simulated` | optional: `true` means the Fiber network is simulated (local stand); without the field it is the real Pudge Testnet |
| refs | `FrameRefs`: `x, y` is the corner of the tile in the full frame; `ref_png`, `tile_png` are PNG in base64 |
| reference and tile | rendered by the coordinator with the same Blender image: the reference has width `REF_WIDTH`, `REF_SPP` = 16, OpenImageDenoise **on** (A-6); the tile `TILE_SIZE²` and the worker's frame use the target spp, no denoise, adaptive sampling off, the same seed. The tile is a border render with the edges shifted by half a pixel: `border_min_x, border_max_x = (x+0.5)/w, (x+64+0.5)/w`; `border_min_y, border_max_y = (h−y−64+0.5)/h, (h−y+0.5)/h` (Blender drops the fractional part of a border; without the shift the tile comes out 64×65 for some `y`) |

## Functions

```ts
encodeAad(job_id: string, k: number, node_id: string): string        // `${job_id}:${k}:${node_id}`
invoiceDescription(job_id: string, k: number): string                // `${job_id}:${k}`
bytesToHex(b: Uint8Array): Hex;  hexToBytes(h: Hex): Uint8Array      // hexToBytes throws on non-hex
toBase64(b: Uint8Array): string; fromBase64(s: string): Uint8Array
sha256(b: Uint8Array): Promise<Hex>
encryptFrame(png: Uint8Array, aad: string, opts?: { key?: Hex; nonce?: Hex })
  : Promise<{ key: Hex; nonce: Hex; ct: Uint8Array }>                // key 32 bytes, nonce 12, ct = ct‖tag
decryptFrame(ct: Uint8Array, key: Hex, nonce: Hex, aad: string): Promise<Uint8Array | null>  // null: tag mismatch
merkleRoot(payment_hashes: Hex[]): Promise<Hex>   // SPEC §7.2: SHA-256(left‖right) over 32 bytes, an odd last
                                                  // leaf is duplicated; 1 leaf is the root; 0 leaves: 0x00…00
isWorkerMessage(x: unknown): x is WorkerMessage   // shape check of what a worker sends
decodePng(png: Uint8Array, maxPixels = MAX_FRAME_PIXELS): Promise<RgbaImage>
                                                  // throws on a broken or unsupported file and when
                                                  // width×height > maxPixels (IHDR is checked before inflating);
                                                  // 16 bit → 8 bit
encodePng(img: RgbaImage): Promise<Uint8Array>    // RGBA 8 bit: tests, the synthetic Replay
// RgbaImage = { width: number; height: number; data: Uint8ClampedArray }  (RGBA, 4 bytes per pixel)
verifyFrame(input: VerifyInput): Promise<VerifyResult>
summarizeMetrics(rows: FrameMetrics[]): MetricsSummary   // SPEC §10.3: p50/p95 (nearest-rank), success rate;
                                                          // one implementation for scripts/metrics.ts and /guide
```

`decodePng` is strict (ADR-0009): the first chunk is `IHDR`, there is one `IHDR` (compression and filter methods 0),
chunk CRCs are correct, `IDAT` chunks are consecutive, `IEND` is empty and last; only the chunks `IHDR IDAT IEND`
are allowed, which is what remains of a Blender frame after the worker's `stripPng` (no APNG, `PLTE`, `tRNS`,
`eXIf`, `pHYs`, text or colour chunks); transparency (alpha below the maximum) is not accepted: the worker renders
an opaque frame. Anything else throws: for a worker's frame that means `SSIM_FAIL`, for a reference it is an
exception.

## `verifyFrame` (SPEC §4.5, §5.1)

The order; the first failure is the verdict and nothing further is computed (the fields are `null`):
1. `sha256(preimage) ≠ payment_hash` → `HASH_MISMATCH` (A-1).
2. `decryptFrame(ct, preimage, nonce, aad)` = `null` → `GCM_AUTH_FAIL`.
3. PNG → grey (BT.601 luma); the frame, downscaled by area averaging to the size of the reference, against the
   reference: SSIM `< ssim_min` → `SSIM_FAIL`. A frame that cannot be decoded → `SSIM_FAIL`, `ssim: 0`.
4. The `TILE_SIZE²` crop at `(x, y)` against the tile: SSIM (`tile_score`) `< tile_ssim_min` or
   `laplace_ratio` = Var(Laplacian of the crop) / Var(Laplacian of the tile) `< laplace_ratio_min` → `TILE_FAIL`.
5. Otherwise `PASS`; `png` is the decrypted frame (with any verdict after step 2).

`thresholds` default to `DEFAULT_THRESHOLDS`; the browser uses the same. `verify_ms` is the time of steps 1–4.

Who is at fault decides the answer (the frame comes from an untrusted worker, the reference from the artist's side):
- Everything the worker or the payment controls (`ct`, `nonce`, `aad`, `preimage`, `payment_hash`, the frame
  itself) gives a **verdict, not an exception**: a non-hex `preimage`/`payment_hash` → `HASH_MISMATCH`; a frame
  that is not a PNG, is larger than `MAX_FRAME_PIXELS` (1920×1080; the coordinator's `CUSTOM_MAX_RES` is not
  above it) or is smaller than the reference → `SSIM_FAIL`, `ssim: 0`; a tile `(x, y)` outside the frame →
  `TILE_FAIL`.
- An unusable reference is a coordinator bug, the worker is not at fault: `ref_png`/`tile_png` cannot be decoded,
  the tile is not `TILE_SIZE²`, the reference width is not `REF_WIDTH`, `x`/`y` are not integers ≥ 0 →
  `verifyFrame` **throws** an `Error`. The coordinator does not trip the CB in that case (the frame goes back to
  the queue, the error goes to the log), the browser shows "cannot verify".
- The order: hash → GCM → decoding the frame → checking the reference → SSIM → tile. The reference is checked after
  the frame is decoded: a frame that cannot be decoded or is over the limit is `SSIM_FAIL` with any reference.
- The coordinator catches its own bug earlier: it checks `ref_png`/`tile_png`/`(x, y)` and the aspect ratio of the
  reference when it generates refs, and at start-up that `CUSTOM_MAX_RES` is not above `MAX_FRAME_PIXELS`.

## Constants (ADR-0015)

One source of truth; modules import the constant instead of repeating the literal.

| Export | Value |
| --- | --- |
| `WORKER_IDS` | `['w1', 'w2', 'w3']` |
| `ROGUE_MODES` | `['wrong_key', 'garbage', 'upscale']` |
| `JOB_ID_RE` | `/^[A-Za-z0-9_-]{1,64}$/`: a job id and the name of a Replay recording |
| `MAX_BLEND_BYTES` | `25 * 1024 * 1024`: the size limit of an uploaded `.blend` |
| `MAX_FRAME_SIDE` | `8192`: the limit of a frame side in `decodePng` (together with `MAX_FRAME_PIXELS`) |
| `type ReplayIndex` | `{ default: string; outputs?: Record<string, ('mp4' \| 'zip')[]> }`: the file `/replay/index.json` |

## Replay recording

`replays/<run>/` (and `apps/web/public/replay/<run>/`): `manifest.json` (`ReplayManifest`), `events.jsonl`,
`metrics.jsonl`, `blobs/<payment_hash>.bin`, `refs/<payment_hash>.json`; the optional `output.mp4` and
`output.zip` are the job's result, the web shows them when they exist. `/replay/index.json` =
`{"default": "<run>", "outputs"?: {"<run>": ["mp4", "zip"]}}`: the default recording and the result files of the
recordings; written by `npm run export-replay`. The web takes the presence of the files from `outputs` and does
not probe them with requests (ADR-0009, item 7).

## Fixtures

`import { fixtures } from '@framemesh/protocol/fixtures'`: one object per type of §6.1–6.3 (and a `JobEvent` of
every `type`), all with `satisfies`. The web mocks, the coordinator tests and e2e take them from here instead of
writing their own.
