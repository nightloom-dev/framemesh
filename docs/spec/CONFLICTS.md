# CONFLICTS: source discrepancies

> **Status: all default decisions R-1…R-19 were accepted by the human (owner) on 2026-12-13** — they are already in `SPEC.md` (tag `R-<n>`).

> References are `file:line` in `docs/spec/sources/`. The default decision is already applied in `SPEC.md` (tag `R-<n>`).
> Rule: on technical matters `TECH.md` wins. Only the human changes a decision, by editing SPEC.

### R-1 How many `fnn` nodes: 4 or 5
- FRAMEMESH.md:179, :254 — "4 real nodes", yet five are listed (Artist, Hub, Worker-1…3); :105 — "all 4 live nodes (Artist + Hub + 3 Workers)".
- TECH.md:32 — "5 `fnn` nodes: Artist, Hub, W1, W2, W3".
- **Decision:** 5 nodes; the UI, README and video say "5".

### R-2 GPU or CPU
- FRAMEMESH.md:3 "idle GPUs", :14 RTX 3090/4090/5090, :79 "GPU Worker Pool", :103 "GPU worker … with RTX", :160 and :247 — tolerance "CPU vs CUDA/OptiX", "an honest render on a different GPU gives Tile SSIM 0.90–0.99".
- TECH.md:11 "Cycles CPU", :75 "in the demo all workers are CPU with the same Blender image", :169 — CPU and GPU noise diverge.
- **Decision:** the demo runs on CPU only, with one Blender image for the workers and the coordinator. GPU and cross-device tolerance are roadmap; the UI and README must not claim that the demo renders on GPU or that the CPU↔GPU tolerance has been verified.

### R-3 L1 cell model
- QUALITY_BAR.md:20 and FRAMEMESH.md:51, :86, :203 — "Worker Stake & Reputation Cell" (one entity per worker) + "Job Reputation Receipt"; FRAMEMESH.md:53, :233 — the worker "owns a portable on-chain history"; :169 — a CB leads to "recording in the CKB Reputation Cell".
- TECH.md:88–92 — a Stake Cell per worker + one Reputation Cell for the whole system (coordinator lock, Type ID, receipt in data); "reputation is signed by the coordinator, not by the worker".
- **Decision:** the TECH model (SPEC §7). The receipt is written when the job is anchored, with `cb_trips` in it; there is no separate transaction per CB. Phrases like "the worker owns its reputation" are roadmap only.

### R-4 How many frames we measure on
- QUALITY_BAR.md:22 — a metrics table "from a real run of at least 24–30 frames", success rate `30/30`.
- TECH.md:151 — e2e "a job of 10 frames"; :144 — metrics without a frame count.
- **Decision:** not a contradiction but two different checks. e2e uses 10 frames (fast); the metrics table and Replay come from a separate 30-frame run; the default demo job is 24 frames.

### R-5 `file:///` links in QUALITY_BAR
- QUALITY_BAR.md:28, :63 — `file:///data/Code/Team/fiber_hackathon/HACKATHON.md#L…`: a local path that does not open in the repo or on the second machine.
- **Decision:** in the repo, link to `docs/spec/sources/HACKATHON.md` (criteria — lines 104–116, rules for working with AI — 171–189). The source file is not edited.

### R-6 Who computes the reference render and the tile
- FRAMEMESH.md:117 — the "Artist Browser / Add-on" computes the reference render and picks the tile itself; :152 — "the artist's client, locally"; :158 — the artist renders the tile "locally" via border render.
- TECH.md:46 — reference renders and tiles are rendered by the coordinator in a Blender process before dispatch.
- **Decision:** the coordinator (SPEC §4.1); the browser does not run Blender. Preparation is per frame so the start is not delayed (see R-9).

### R-7 Who issues the verdict
- FRAMEMESH.md:105, :135–141 and QUALITY_BAR.md:18 — verification and the Circuit Breaker run "right in the judge's browser"; FRAMEMESH.md:111 — the "Browser / Add-on" verifies.
- TECH.md:65 — the authoritative verdict belongs to artist-agent, the browser verifies independently; :137 — the add-on does not decrypt.
- **Decision:** TECH. The browser repeats the verification with the same code and shows any mismatch; the CB, the ban and the reassignment are done by artist-agent.

### R-8 Unmeasured numbers
- FRAMEMESH.md:133, :183 "~150–300 ms" per payment; QUALITY_BAR.md:104 "~200 ms"; FRAMEMESH.md:185 SSIM "0.98 → 0.14"; :247 "0.90–0.99" and "below 0.55"; :159 a tile "in ~30–100 ms".
- TECH.md:69 — thresholds are "initial, calibrated on a real run"; :144 — metrics are computed from a run.
- **Decision:** the UI, README and `/guide` show only measured values (`metrics.ts`); thresholds come from env after calibration. Numbers from the pitch are not copied into the product.

### R-9 "Start in 5 s" and "5 tabs" versus a single live job
- QUALITY_BAR.md:30 — the judge "starts a real render in 1 click in < 5 seconds"; :74, :115 — a limit on parallel sessions and a check under "5 tabs".
- TECH.md:141 — one live job at a time, the rest queue with an ETA or use Replay; :46 — reference renders are prepared "before dispatch".
- **Decision:** a global lock, as in TECH. The 5 s start is guaranteed only on a free stand; a busy stand immediately shows the queue with an ETA and a Replay button. Preparation is per frame: the first frame goes to a worker without waiting for the reference renders of the whole job.

### R-10 API and attack modes
- TECH.md:77 — `POST /api/demo/rogue {mode}` "for W2"; TECH.md:104 — the same method with `{worker, mode}`.
- FRAMEMESH.md:157 — upscale from "128×72 @ 4 samples"; TECH.md:79 — "1/8 resolution at 4 spp".
- **Decision:** `{worker, mode}`, `worker` defaults to `W2`; upscale as in TECH. The mode resets after the CB trips (assumption).

### R-11 Worker container network
- FRAMEMESH.md:172 — Blender "in an isolated container without network".
- TECH.md:127 — "no internet access (internal network only)"; :171 — `fnn` RPC has no authorization.
- **Decision:** no internet; on the internal network only the coordinator and the worker's own `fnn-wi`. Otherwise the worker process could call the RPC of the Artist or Hub node, which has no authorization.

### R-12 Frame price and USD
- FRAMEMESH.md:183, :188 — both "0.15 CKB" and "$0.03" per frame; :206 — USD as a "DISPLAY RATE".
- TECH.md:161 — `PRICE_PER_FRAME_SHANNONS=` with no value.
- **Decision:** the default price is 0.15 CKB (15 000 000 shannons); the UI shows CKB only. 0.15 CKB = $0.03 implies a rate of $0.20 per CKB, and showing USD at an invented rate would look like fake data.

### R-13 How many steps in `/guide`
- QUALITY_BAR.md:31 — "instructions of 5 short steps", "all 4 killer features"; 4 are listed (:32–35), the fourth combines the crypto proof and Explorer.
- **Decision:** 5 steps — the fourth is split into "Inspector" and "Anchor → Explorer" (SPEC §9.2).

### R-14 What "0 extra payments after pause" means
- QUALITY_BAR.md:71 — "0 extra payments after pause"; :34 — "keeping 100% of unspent CKB".
- TECH.md:84 — in-flight HTLCs complete, no new ones start; :154 — "no new `send_payment` within 10 s".
- **Decision:** TECH: after the Pause response there is not a single new `send_payment`; payments already started complete, their frames are verified and stay with the artist.

### R-15 Video format
- FRAMEMESH.md:190 — "WebM/MP4".
- TECH.md:102 — `output.{zip,mp4}`; QUALITY_BAR.md:57 — "ZIP/MP4".
- **Decision:** MP4 and ZIP, no WebM.

### R-16 The "Real vs Simulated" table is incomplete
- FRAMEMESH.md:197–206 — almost everything is "100% REAL"; only the placement of the Artist and worker nodes is marked as simulated.
- HACKATHON.md:89, :236 — mocks and playing the user's side must be marked explicitly; TECH.md:92 — reputation is signed by the coordinator; TECH.md:142 — rebalancing with payments from workers back; QUALITY_BAR.md:65 — an honest table.
- **Decision:** the SPEC §11 table adds: the artist side (artist-agent on our VPS), workers on a single VPS, rebalancing, the coordinator signing reputation, Replay.

### R-17 Anchor "instant" or queued
- FRAMEMESH.md:190 — the anchor button "with an instant link to a real transaction".
- TECH.md:91 — anchors run strictly in sequence, each waits for the previous one to commit.
- **Decision:** `tx_hash` is returned right after sending, the UI shows pending → committed; if the previous anchor is not yet confirmed, the new one waits in the queue and the UI shows this.

### R-18 What the e2e is called
- QUALITY_BAR.md:67 — "`npm run test:e2e` or `./scripts/verify-e2e.sh`".
- TECH.md:27, :147 — `scripts/verify-e2e.ts`, run with `npm run test:e2e`.
- **Decision:** `scripts/verify-e2e.ts` via `npm run test:e2e`.

### R-19 What goes into `aad`
- FRAMEMESH.md:121 — `job_id || frame_k || worker_pubkey`.
- TECH.md:52 — `job_id‖k‖worker_node_id`.
- **Decision:** `worker_node_id` from the `node_info` of the worker's node; the encoding is in SPEC §4.7.
