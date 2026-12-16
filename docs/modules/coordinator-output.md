# coordinator — output.zip and output.mp4 (framemesh-920.32)

`apps/coordinator/src/output.ts`: `GET /api/jobs/:id/output.zip` and `output.mp4` (SPEC §6.1) for a finished job (`done`, `cancelled`, `failed`): the result is the verified frames, whatever there are.
`server.ts` has three hooks: the `output` option, the route, `output.forget` when a job is forgotten; `main.ts` builds it from configuration.

## Where frames come from
The decrypted PNG exists only inside `verifyFrame`. `output.wrap(payments)` wraps `verify` and on a `PASS` verdict
keeps the PNG **in memory**, cut at the end of the IEND chunk (the decoder stops there, anything appended after IEND was not verified) (there is no second storage on disk; encrypted blobs in `blobs.ts` are evictable and useless without the key).
The `OUTPUT_MAX_BYTES` ceiling (default 256 MiB, max 1 GiB) is memory for all jobs (frames and the cached mp4) and the limit of one job; the mp4 leaves with its job on eviction. A frame does not fit:
finished jobs go first (oldest first), a running one is not touched; still does not fit — the job has no result (413), a line in the log.
Frames and mp4 live until `jobForgotten` (`refsKeepMs`, 10 minutes after the job ends); after that 404.

## Responses
| Case | Code |
| --- | --- |
| no such job / it has no verified frames / they are forgotten | 404 |
| job queued, running or paused | 409 |
| frames did not fit the ceiling | 413 |
| mp4: no `FFMPEG_BIN` or it is not an executable file | 503 (zip works) |
| mp4: time ran out / result larger than `MP4_MAX_BYTES` / ffmpeg crashed | 504 / 413 / 502 |

## ZIP
Method "stored" (PNG is already compressed), own writer: local headers, central directory, CRC-32 from `node:zlib`, no zip64.
`Content-Length` is known in advance; served as a stream waiting for `drain`. Names only `frame_NNNN.png`, NNNN = frame number + 1
(job frames are numbered from 0), file time is fixed.

## MP4
`ffmpeg` as a child process without a shell, argument array; PNGs go to stdin (`image2pipe`, 24 fps, libx264 yuv420p,
sizes padded to even), only `output.mp4` is written to disk, in a temp directory that is always removed.
Limits: `FFMPEG_TIMEOUT_MS` (default 120000, SIGKILL), `-fs` and the `MP4_MAX_BYTES` check (default 64 MiB).
One build at a time (queue), parallel requests for one job share one build; a started build runs to the end (with the time limit) even if clients left, the result goes to the cache; `forget` and job eviction stop it.
The result is cached in memory until `forget`. The coordinator image (`apps/coordinator/Dockerfile`) carries ffmpeg from Debian, the path is in `FFMPEG_BIN`.

## Configuration
`OUTPUT_MAX_BYTES`, `FFMPEG_BIN` (absolute path), `FFMPEG_TIMEOUT_MS`, `MP4_MAX_BYTES` — see `.env.example`.

## Tests
`output.test.ts`: the zip is read by an independent parser (central directory + CRC of each frame); non-done has no archive; ceiling and
time limit (fake timers) with separate tests; fake binary; the live test with real ffmpeg is skipped without `FFMPEG_BIN`.

## Fixes framemesh-920.45
- A new job frame (PASS after cancel) resets the mp4 cache and returns its bytes to the budget; the job has a `gen` counter, growing with each frame.
  A build started at a lower `gen` is not cached and not accepted by new requests (they start their own); its waiters get their own result.
- An mp4 that does not fit `OUTPUT_MAX_BYTES` even after evicting old finished jobs is not cached. Chosen "remember"
  (not "evict more"): there is nothing more to evict, and a repeated ffmpeg per request is not needed. Waiting and following requests get 413
  without a launch until `gen` changes.
- `forget` or eviction during a build: waiters get 404 (the job is gone), not 499.
- Response idle: a reader that moves no bytes for `RESPONSE_IDLE_MS` (30 s) is cut off (`res.setTimeout`) for zip, mp4 and the frame blob route;
  it cannot keep frames in memory any longer.
- The ffmpeg directory is created in `tmpDir` (option `createOutput`, default `os.tmpdir()`); tests set their own root and look for leftovers only there.
