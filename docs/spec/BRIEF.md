# BRIEF: FrameMesh

> Read this instead of SPEC. Details — via `INDEX.md` into the `SPEC.md` section; source discrepancies — `CONFLICTS.md`;
> acceptance — `ACCEPTANCE.md`; work split and milestones — `PHASE0.md`.

## What we build (§1.1)

A P2P Blender Cycles render farm where every frame is paid for via Fiber on CKB Pudge Testnet: the worker encrypts
the frame with a key that is also its invoice's `payment_preimage`; the artist gets the key only after paying and
verifies the frame in ~20 ms; a cheater loses access after the first bad frame, the artist loses at most one frame's price.

## Topology (§3.3)

- One VPS, Docker Compose, only Caddy (HTTPS) is exposed. 5 `fnn v0.10.1` nodes:
  `Artist ──▶ Hub ──▶ W1/W2/W3`, Hub peers with a public Pudge node.
- Hub opens the Hub→Wi channels with `tlc_fee_proportional_millionths: 50000` (5%). The route is always Artist→Hub→Wi;
  `Δartist = Δworker + hub_fee` to the shannon.
- coordinator: API and WS, a queue with one live job, reference renders, artist-agent on the Artist node, Circuit Breaker,
  L1 anchor, Replay, metrics. 3 workers with Blender on CPU. Web Studio. `fnn` RPC is closed to the outside; a worker sees
  only the coordinator and its own node.

## Frame `k` protocol (§4)

1. Coordinator renders a 128×72 reference render at 4 spp and a secret 64×64 tile at full quality; tile coordinates
   are never sent to the worker.
2. Worker receives `{job_id, k, seed_k, spp, res}`, renders a PNG, encrypts it with AES-256-GCM under a random 32-byte
   `key`, `aad = job_id‖k‖node_id`.
3. Worker: `new_invoice` on its own node with `payment_preimage = key`, `hash_algorithm: sha256`; `ct‖tag` → coordinator.
4. artist-agent: `parse_invoice` (amount, payee, sha256, uniqueness) → `send_payment` → `get_payment` until
   `Success` → preimage.
5. `packages/protocol`: `SHA-256(preimage) = payment_hash` → decryption → SSIM 128×72 → tile (SSIM and
   Laplacian). PASS — the worker gets the next frame; FAIL — banned until the job ends, the frame is requeued with a new tile.
6. The browser repeats step 5 itself via WebCrypto; until a frame is paid, only ciphertext crosses the network.
7. A worker has at most one frame "paid, not verified" — loss to a cheater ≤ 1 frame.

## P0 scope (§1.3)

- Stand on Pudge: 5 nodes, channels, 5% fee, Hub peering; 3 workers `blender -b --disable-autoexec` (CPU).
- Protocol, two-level verifier, Circuit Breaker, `garbage` / `upscale` / `wrong_key` attacks on W2,
  frame reassignment.
- L1 via `@ckb-ccc/ccc`: a Stake Cell per worker, a Reputation Cell with the job receipt (anchor on button press).
- Web Studio: 3 scenes and `.blend` upload ≤ 25 MB, Topology Bar, timeline with a ciphertext mosaic, Inspector,
  attack panel, Pause/Resume/Cancel, video and ZIP, anchor, `/guide` (5 steps + Real vs Simulated + metrics),
  Replay without a backend. UI in English.
- Add-on `framemesh_addon.py` on `urllib`. Operations: health, restarts, rate limit, rebalance, metrics.
- Out of scope: GPU, slashing, xUDT, CCH, Hosted LSP, WASM node, mainnet. Video, README texts, business,
  user validation, CKBoost — done by humans.

## Real vs simulated (§11)

Real: nodes, channels, multihop and fee on Pudge; Blender rendering; crypto and in-browser verification;
verifier and attacks; L1 transactions; add-on. Marked as simulated: the artist side (Artist node and
artist-agent on our VPS), workers are our containers, rebalance, reputation signed by the coordinator, test
CKB, Replay is a recording.

## Deadlines (UTC)

- Today is 13.12. Code freeze — **17.12 20:00**. Submission — **18.12 23:59**, no extensions.
- Milestones: M0 — 14.12 06:00, M1 — 15.12 12:00, M2 — 16.12 18:00, M3 = code freeze (PHASE0 §6).
- After the freeze — only bug fixes and a run on a clean clone.

## Split (PHASE0 §2)

- naezo (~59 agent-hours): `root`, `protocol` (contract), `web`, `addon`, `scenes`, `acceptance`
  (live e2e, Playwright, `metrics.ts`, Replay export).
- unwinned (~57): `fnn` (client and probes), `coordinator` (including artist-agent and L1), `worker`, `infra`
  (compose, nodes, channels, Stake Cells, rebalance).
- Contract — `packages/protocol`: owned by naezo; changing exports requires unwinned's approve.

## Main risks (§13)

1. RPC fields were checked against `develop`, not `v0.10.1` — an M0 probe before any code relies on them.
2. Whether a `v0.10.1` invoice carries the payee key (payee check) — M0 probe.
3. Tile determinism: CPU, denoise off, a single Blender image, thresholds calibrated from a run.
4. Pudge lag during judging — Replay; one live job per stand — a queue with ETA.
5. Test CKB and a VPS with a domain — from humans by the end of M0.
6. `fnn` RPC has no auth — internal networks only.
