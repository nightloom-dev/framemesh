# Acceptance scenarios

> Read-only for workers. Only what a machine checks; video, the blind run, user validation and
> quests are not included. Until a scenario is implemented, its test stays `skip` — the lead removes it in the milestone-closing PR.
>
> Check types:
> - **e2e** — `npm run test:e2e` (`scripts/verify-e2e.ts`): HTTP, WS and CKB RPC against the live stand on Pudge;
> - **playwright** — `e2e/*.spec.ts`, Chromium, against the stand (`BASE_URL`) or Replay mode;
> - **unit** — vitest in the package; for coordinator — a fake `fnn` on fixtures from the M0 probe;
> - **blender** — a `blender -b` script on the same image as the workers;
> - **static** — repo and config checks in CI.

## M0 — foundation

### AC-0.1 Gate is green
Steps: fresh `main` → `scripts/verify` locally and in CI.
Expected: exit code 0; npm workspaces build, typecheck, lint and unit pass.
Check: static.
SPEC: §3.1, §3.2.

### AC-0.2 Probes recorded
Steps: open `docs/architecture/contracts/fnn-rpc.md`, the `packages/fnn` fixtures, the Blender and ccc probe notes.
Expected: every RPC from §2.3 has a real request and response from Pudge (`v0.10.1`); a test checks that each
method's fixture exists and parses with the `packages/fnn` types.
Check: unit (`packages/fnn`).
SPEC: §2.2, §2.3.

### AC-0.3 Contract protocol v0
Steps: fixtures for all DTOs of §6.1, events of §6.2 and messages of §6.3 → typecheck with `satisfies` against the `protocol` types.
Expected: all fixtures are valid; web mocks and coordinator tests use these same fixtures.
Check: unit (`packages/protocol`).
SPEC: §4.7, §6.

## Protocol and verifier

### AC-1 Frame crypto
Steps: encrypt a PNG per §4.3 → decrypt with the same key; then with a key ≠ preimage; then with the `aad` of another
`k` and another `node_id`; `SHA-256(preimage)` from the `new_invoice` fixture.
Expected: decryption matches byte for byte; the other cases → `GCM_AUTH_FAIL`; `SHA-256(preimage)` equals the
`payment_hash` of the real invoice; `aad` encoding matches the §4.7 test vectors.
Check: unit (`packages/protocol`).
SPEC: §4.3, §4.7.

### AC-2 Verifier test vectors
Steps: frames of the three demo scenes with reference renders and tiles → `verifyFrame`; forgeries: black frame, noise, frame `k+5`,
1/8 upscale at 4 spp, full resolution at 4 spp.
Expected: honest → `PASS`; black, noise, foreign → `SSIM_FAIL`; upscale → `TILE_FAIL` with `ssim ≥ SSIM_MIN`;
4 spp → `TILE_FAIL`.
Check: unit (`packages/protocol`).
SPEC: §5.1, §5.2.

### AC-3 Browser and Node give the same verdict
Steps: run the same vectors as in AC-2 in Chromium (the page loads the `protocol` bundle) and in Node.
Expected: verdicts match; `ssim`, `tile_score`, `laplace_ratio` differ by at most 1e-9.
Check: playwright.
SPEC: §4.5.

### AC-4 Invoice checks
Steps: artist-agent receives an invoice with a wrong amount; another worker's payee; `hash_algorithm` `ckb_hash`;
an already seen `payment_hash`; a foreign `description`; `get_payment` = `Success` without `payment_preimage`.
Expected: in the first five cases `send_payment` is not called, CB `INVOICE_FAIL`, `loss` = 0; in the sixth the frame
is not verified and does not reach the timeline.
Check: unit (coordinator, fake `fnn`).
SPEC: §4.4.

### AC-5 One frame in flight, ban, new tile
Steps: a 10-frame job with three fake workers; one returns a bad frame.
Expected: no worker gets `assign` before the verdict on its previous frame; after FAIL the
banned worker gets no assignments until the job ends; the reassigned frame gets new `(x_k, y_k)`.
Check: unit (coordinator).
SPEC: §4.6, §5.3.

### AC-6 Tile does not leak
Steps: record all coordinator → worker messages during a job; before `frame_paid(k)` request `GET /api/jobs/:id/refs/:k`.
Expected: messages to the worker contain only the `assign` fields from §6.3, with no coordinates, reference renders or tiles; refs before
payment → 404, after → 200.
Check: unit (coordinator) + e2e.
SPEC: §4.6, §6.1.

## Live stand

### AC-7 Stand is ready
Steps: `GET /api/health`, `GET /api/network`; look up each funding tx via CKB RPC `get_transaction`.
Expected: health 200; 5 nodes with `node_id`; Artist→Hub and Hub→W1..3 channels in `ChannelReady`; Hub's peers include
the public Pudge node; funding txs are found; links of the form `https://pudge.explorer.nervos.org/transaction/0x…`.
Check: e2e.
SPEC: §3.3, §6.1.

### AC-8 10-frame job
Steps: take balances (`/api/network`), start a 10-frame job on a demo scene, wait for `job_done`, take balances.
Expected: 10 × `PASS`; for every frame `SHA-256(preimage) = payment_hash`; `Δartist = Δworker + hub_fee`
to the shannon; `hub_fee` = 5% of the amount up to rounding; only workers that received frames earned.
Check: e2e.
SPEC: §3.3, §4.

### AC-9 `wrong_key` attack
Steps: `POST /api/demo/rogue {worker: "W2", mode: "wrong_key"}`, a 10-frame job.
Expected: `circuit_breaker` with `GCM_AUTH_FAIL`, `loss` = frame price + fee; Δartist = 11 × (price + fee);
the frame is reassigned to W1 or W3 and passes; W2 gets no `frame_assigned` until the job ends; the mode is reset after the CB.
Check: e2e.
SPEC: §5.3, §5.4.

### AC-10 `garbage` attack
Steps: as AC-9 with `mode: "garbage"`.
Expected: `SSIM_FAIL`, loss of 1 frame, the frame is reassigned and passes, all 10 frames `PASS`.
Check: e2e.
SPEC: §5.1, §5.4.

### AC-11 `upscale` attack
Steps: as AC-9 with `mode: "upscale"`.
Expected: `TILE_FAIL` with `ssim ≥ SSIM_MIN` for that frame; loss of 1 frame; the frame is reassigned and passes.
Check: e2e.
SPEC: §5.1, §5.4.

### AC-12 Pause, Resume, Cancel
Steps: a 24-frame job; after the third `frame_paid` — Pause; wait 10 s; Resume; in a second job — Cancel.
Expected: for 10 s after the Pause response there are no new `frame_paid`, and Artist's `local_balance` does not change once
in-flight payments complete; after Resume all frames `PASS`; after Cancel the lock is released and a new job starts immediately.
Check: e2e.
SPEC: §6.4.

### AC-13 Anchor on L1
Steps: after AC-8 — `POST /api/jobs/:id/anchor` twice; then anchor another job.
Expected: `tx_hash` is found via `get_transaction`; a new Reputation Cell with the same Type ID, whose data is a
receipt with `job_id`, `verified`, `failed`, `cb_trips` and a `merkle_root` equal to the one computed locally from the
job's `payment_hash` values; a repeat anchor returns the same `tx_hash`; the next anchor spends the previous one's output.
Check: e2e.
SPEC: §7.2.

### AC-14 Stake Cells
Steps: via the CKB indexer find cells by each worker's lock; run `register-workers.ts` again.
Expected: W1–W3 have one Stake Cell each, `fnn_node_id` in data equals `node_id` from `node_info`; the rerun
creates no new cells.
Check: e2e.
SPEC: §7.1.

### AC-15 Queue and rate limit
Steps: start a job; immediately a second one; then a series of `POST /api/jobs` from one IP above the limit.
Expected: the second job is `queued` with `eta_s` and starts after the first; never two `running` at once; above the
limit — 429.
Check: e2e.
SPEC: §6.4.

### AC-16 RPC closed from outside
Steps: from an external host, open TCP connections to the stand's public address on the `fnn` RPC ports; parse
`infra/docker-compose.yml`.
Expected: only 80 and 443 are open from outside; in compose only Caddy has `ports:`.
Check: e2e (external host) + static.
SPEC: §3.3, §10.5.

### AC-17 Metrics on 30 frames
Steps: a 30-frame job → `scripts/metrics.ts` on its `metrics.jsonl`.
Expected: 30 lines with all §10.3 fields; a table of p50 and p95 for `payment_ms` and `verify_ms`, success rate 30/30,
`blob_bytes`, `fee`.
Check: e2e.
SPEC: §10.3.

### AC-18 Rebalance
Steps: set `ARTIST_MIN_BALANCE_SHANNONS` above Artist's current balance, run the rebalance; repeat during
a live job.
Expected: with no job, Artist's balance rises above the threshold through W→Hub→Artist payments; during a job the rebalance
does not run.
Check: e2e.
SPEC: §10.2.

## Blender and upload

### AC-19 Scripts inside `.blend` do not run
Steps: a `.blend` with an auto-run text script and a driver expression that write a marker file →
rendered by a worker.
Expected: the render succeeds, no marker; the Blender process argv contains `--disable-autoexec`.
Check: blender + unit (argv assembly).
SPEC: §8.1, §8.2.

### AC-20 Sandbox limits
Steps: a scene with huge spp; from the worker container, `curl https://example.com` and a request to the `fnn-artist` RPC;
parse compose.
Expected: the process is killed after 60 s, `frame_error`, the worker stays alive; argv contains `-t 2`; the outside network and Artist RPC
are unreachable; workers have memory and CPU limits, `read_only: true`, tmpfs `/tmp`.
Check: blender + e2e (on the stand) + static.
SPEC: §8.2, §3.3.

### AC-21 Uploaded file validation
Steps: `POST /api/jobs` with a PNG renamed to `.blend`; with a 26 MB file; with a `.blend` in gzip and in zstd; with a
gzip archive of a non-Blender file; with a plain `.blend`.
Expected: 400; 413; accepted; accepted; 400; accepted.
Check: unit (coordinator) + e2e.
SPEC: §8.3.

## UI

### AC-22 Only ciphertext on the network before payment
Steps: Playwright records all HTTP responses and WS frames during a live job.
Expected: for each `k` before `frame_paid(k)`: `/api/frames/:job/:k` responses are `application/octet-stream`,
do not start with the PNG signature `89 50 4E 47`, entropy ≥ 7.9 bits per byte; `refs/k` was never served with 200;
frame `k`'s preimage does not appear in WS. After payment: blob length = decrypted PNG length + 16, the frame
canvas is non-empty.
Check: playwright.
SPEC: §4.6, §9.1.

### AC-23 Live flow in the UI
Steps: on an idle stand open `/network`, then `/studio`, start a scene, wait for it to finish in
Studio, open a frame in Inspector, press Anchor.
Expected: first `frame_assigned` ≤ 5 s after the click; on `/network` Topology shows 5 nodes, balances, links to
funding txs; after start the URL is `/studio/<id>`; the frame is first a mosaic, then an image; Inspector shows all §9.1 fields and `SHA-256 match ✓`; the video plays
(`duration` > 0); the ZIP contains all PNGs; after Anchor — an Explorer link with `tx_hash`.
Check: playwright.
SPEC: §9.1, §6.2; ADR-0023.

### AC-24 Attacks and Pause in the UI
Steps: for each of the three modes — a job from `/studio` and Chaos test in the Workers tab; separately —
Pause midway.
Expected: a red CB banner with its mode's reason and the loss; W2 is marked as cut off in the Workers tab; the job reaches 100%;
for `upscale`, two non-empty enlarged tiles are visible. While paused, Artist's remaining balance is shown, and no new paid frames
appear in the log for 10 s.
Check: playwright.
SPEC: §9.1, §5.4.

### AC-25 Verdict mismatch is visible
Steps: Playwright replaces the `verdict` of one `frame_verified` in WS with the opposite.
Expected: that frame shows a browser/server mismatch warning.
Check: playwright.
SPEC: §4.5.

### AC-26 Replay works without a server and with real crypto
Steps: open `/recording`; block all requests to `/api` and `/ws`; play the recording; then alter
one byte in the blob of one recorded frame.
Expected: the header shows the recording badge (Recording); the recording plays in full, including CB and Inspector with `SHA-256 match ✓`; the frame with
the altered byte → `GCM_AUTH_FAIL`.
Check: playwright.
SPEC: §9.4.

### AC-27 `/guide` page
Steps: open `/guide`.
Expected: 5 steps with checkboxes (§9.2); a table with all §11 rows; a metrics table; the add-on link
serves the `.py` with code 200.
Check: playwright.
SPEC: §9.2, §11.

### AC-28 Zero errors in Console
Steps: AC-23 and AC-26 while collecting `console` and `pageerror`.
Expected: 0 errors.
Check: playwright.
SPEC: §9.3.

### AC-29 Layout
Steps: Studio on a recording (`/recording`, recording played, frame selected), `/studio`, `/renders`, `/network`,
`/addon` and `/guide` at 1440×900, 1280×720, 375×812; screenshots go to artifacts.
Expected: no horizontal scroll on any page; in Studio at 1440×900 and 1280×720 the three columns
(render controls, frame with grid, Inspector) are visible and do not overlap; elements with
numbers and hashes have `scrollWidth ≤ clientWidth`.
Check: playwright.
SPEC: §9.3; ADR-0023.

### AC-33 Site structure
Steps: open `/`; go through the header tabs and the Guide button; open `/?mode=replay`, `/?job=<id>`, the old
`/app`, `/app/renders/<id>`, `/app/replay` and a non-existent path; open `/studio` with `/api` unavailable.
Expected: `/` → `/studio`; the Studio, Renders, Fleet & Network, Add-on and Guide tabs open without
a page reload (the header is the same DOM element); `/?mode=replay` and `/app/replay` → `/recording`,
`/?job=<id>` and `/app/renders/<id>` → `/studio/<id>`, `/app` → `/studio`; a non-existent path shows "Not found"
with a link to Studio; with `/api` unavailable, `/studio` shows a single "stand unavailable" state with a link to the
recording and no disabled panels; `/framemesh_addon.py` from the `/addon` page is served with code 200; on
`/recording` there are no requests to `/api` and `/ws`.
Check: playwright.
SPEC: §9.1; ADR-0023.

## Add-on and repo

### AC-30 Add-on
Steps: `blender -b` installs and enables `framemesh_addon.py`, calls the "Render on FrameMesh" operator against the stand.
Expected: the FrameMesh panel is registered in Render Properties; a job is created; PNGs of all frames are downloaded to
`scene.render.filepath`.
Check: blender.
SPEC: §8.5.

### AC-31 Clean clone
Steps: CI clones the repo into an empty directory and runs the README commands: `npm ci`, build, unit; `docker compose
config` with `.env.example`.
Expected: everything works without manual edits, exit code 0.
Check: static.
SPEC: §1.2.

### AC-32 Secrets and env
Steps: gitleaks over the repo; search for `process.env.*` in the code.
Expected: no secrets; every variable used in the code is in `.env.example`.
Check: static.
SPEC: §10.4, §10.5.
