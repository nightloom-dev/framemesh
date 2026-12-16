# coordinator — Replay recording (framemesh-920.31)

`apps/coordinator/src/replay.ts`: each job is written to a directory for the Replay engine on another machine (contract layout,
`ReplayManifest`). The recorder subscribes to the same events the browser sockets get, and to shell snapshots.

## Layout

`<REPLAY_DIR>/<run>/`, where `run` = `job_id` (pattern `[A-Za-z0-9_-]{1,64}`, checked before any path):

| File | What | When written |
| --- | --- | --- |
| `manifest.json` | `ReplayManifest` (`run`, `job_id`, scene, frames, price, `started_at`, `network` from `NETWORK_JSON`) | when the job is created; via `.tmp` and `rename` |
| `events.jsonl` | every `JobEvent` of the job, one per line, in emit order (including `balances`) | on each event |
| `metrics.jsonl` | `FrameMetrics` for each verdict (`frame_verified`) | on each verdict |
| `blobs/<payment_hash>.bin` | encrypted frame `ct‖tag`, as stored in the shell storage | only after `frame_paid` of this attempt |
| `refs/<payment_hash>.json` | `FrameRefs` — the snapshot the shell serves at `/api/jobs/:id/refs/:k` | only after `frame_paid` and when the snapshot is received |

`payment_hash` in the file name is `0x` + 64 lowercase hex (as in events and in the web reader: `blobs/${payment_hash}.bin`).
Blob and refs are written via `.tmp` and `rename`: a reader never sees half a file.

## FrameMetrics fields

`k`, `worker`, `payment_ms`, `fee` come from `frame_encrypted` and `frame_paid`; `verify_ms` and `verdict` from
`frame_verified`; `blob_bytes` is the size of the written blob. `render_ms` and `encrypt_ms` are worker measurements from its
`frame_ready` (the shell calls `replay.measured(job, k, worker, render, encrypt)` before passing the message to the core; the recorder
keeps the latest per frame together with the worker and writes them only into that worker's attempt row). A worker without these fields (old) gives 0 = "no measurement", `summarizeMetrics` shows 0 ms.
There is one row per paid attempt with a verdict, not one per frame: a frame reissue adds another row. An attempt without
`frame_verified` (`INVOICE_FAIL`) gives no row.

## What is never written

Before `frame_paid`, no blob, refs (tile position, reference) or keys reach the disk. An unpaid frame leaves
no blob and no refs. `events.jsonl` holds only what the browser already gets over the socket (the key is in `frame_paid`, after payment).

## Order, failures, memory

- A job's writes go through one queue: lines are not interleaved. `refs` wait for their snapshot outside the line queue.
- The first write error (disk, permissions, size limit) is logged once per job and stops that job's recording.
  If the error hit mid-line, the file is truncated to its length before the line. Next to the recording a
  `damaged.json` is placed (`reason`, `cut_line: true` if a partial line stayed on disk, `at`); the log line says whether it could be
  written (written via `.tmp` and `rename`: a failed overwrite leaves the previous marker intact, only `.tmp` is removed; if even the first fails on a full disk, an empty `damaged.json` remains and also means "damaged"). After a failure nothing is appended, the cut tail does not grow. A recording with `damaged.json` is incomplete: it is a whole prefix,
  and with `cut_line` the end of `events.jsonl` has a line without `\n`. The web reader rejects such an `events.jsonl` entirely
  (`JSON.parse` of every line); request to naezo: skip the last line without `\n` if it does not parse.
  The job, payment and sockets do not wait for the disk and do not notice the failure.
- The job directory is created without `recursive` (the parent `REPLAY_DIR` is created on its own). If the directory already exists, recording of that
  job is turned off with one log line, the old run is untouched.
- After `done|failed|cancelled` the recording stays open while a payment is in flight (`frame_encrypted` without
  `frame_verified`): its `frame_paid` and verdict go into the recording. Closing: `QUIET_MS` (10 s) after the last event,
  when nothing is in flight and the write queue is empty (the last `balances` arrives in that time); or at most
  `REPLAY_TAIL_MAX_MS` (default 300 s) after the job ends, whichever is earlier (longer while output.* is being built). An attempt encrypted after the job ended is released by the core without payment and without an event: it does not count as in flight. A release after a failed payment in a cancelled job gives no event (a new core event is needed), so such a tail holds the recording until the hard limit. A payment that runs longer than the hard
  limit loses its tail. Before: a fixed 120 s `END_GRACE_MS`.
- `close()` on shutdown waits for the queue at most 5 s and returns even if the disk hangs. It also waits for refs still in flight as a promise (`paid(..., refs)`), then for the queue they joined: it used to return before they were written, and a recording without refs that had room, or without the "skipped" marker, depended on disk speed (920.64).

## Configuration

`REPLAY_DIR` (optional): absolute path outside the repository. Empty or unset = recording off.
A relative path = startup error naming the variable. The directory is created automatically.

- `REPLAY_JOB_MAX_MB` (64): cap for blob and refs of one job (about two SPEC 9.4, 30 MB). The first blob that does not
  fit sets `damaged.json` with `images_cut: true`, one log line; from then on blob and refs are not written,
  while events and metrics continue to the usual final events (`job_done` etc.): refs go together with their blob (blob written — refs are written, within limit + 1/8; no blob — no refs), frames after the cut stay without
  an image (404 on blob), Replay runs to the end. Hard limit: events, metrics and manifest do not grow beyond
  limit + 1/8 of the limit (8 MiB at 64: events of a real 24-frame job take under 1 MB); past it recording
  stops as on any write error (`damaged.json` with `reason`; fields of the earlier mark, including `images_cut`, are kept), so the recording does not grow without bound.
- `REPLAY_MAX_MB` (1024, at least two job limits): at recording start old recordings are deleted, oldest first
  (by `manifest.json`), until the directory fits in `REPLAY_MAX_MB` minus the job limit (room for one more full recording).
  Not deleted: this process's job, a recording touched in the last 10 minutes (it may be being read or copied now),
  a recording with a `.keep` file. A recording is only a real folder (not a link) named like a job, whose `manifest.json` is a regular file (not a link or directory), parses, is version 1 and names the same `job_id`; everything else is left alone (links are not followed). Parallel cleanups merge into one. If there is nothing more to delete, one log line.
- `REPLAY_TAIL_MAX_MS` (300000): hard limit of the tail after the job ends (see above).

## Limits

Only jobs of this process; after a restart the recording is not continued. Free disk space is not checked (when it runs
out, the job's recording stops and is marked). One blob of the largest frame (1920x1080, 16-bit RGBA) is up to
16 654 352 bytes, so 24 such frames do not fit in 64 MB: the limit is sized for demo scenes; for big scenes it must be
raised. The process cannot see the recording reader (web): protection from deletion under a reader is only 10 minutes after the last
write and `.keep`.

## Job result

At the end of a job (done, cancelled, failed) the coordinator puts `output.zip` and `output.mp4` in the recording folder — the same bytes the `/api/jobs/:id/output.*` routes serve (`recorder.output`, MP4 assembly may finish after the quiet period: the job is held until the file is written). Files are written whole (temp name, then rename), count against the separate `REPLAY_JOB_MAX_MB` limit, and are not part of the event limit; a file that does not fit or fails to write is one log line, the recording is unchanged. No frames or assembly failed — no file; no recording (recording off, dropped or marked) — silently nothing.
