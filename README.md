<div align="center">
  <img src="docs/assets/logo.svg" alt="FrameMesh logo" width="72" height="72">
  <h1>FrameMesh</h1>
  <h2>Blender rendering, paid frame by frame over Fiber</h2>
  <p>
    <strong>A peer-to-peer Blender Cycles render farm where every frame is a separate Fiber Network payment on CKB.</strong><br>
    The worker sends each frame encrypted, and paying its invoice reveals the key. A bad frame costs the artist
    one frame, then that worker is cut off. Nothing is prepaid.
  </p>
  <p>Website: <a href="https://framemesh.nightloom-dev.com">framemesh.nightloom-dev.com</a></p>
  <p>
    <a href="https://github.com/nightloom-dev/framemesh/actions/workflows/verify.yml"><img src="https://github.com/nightloom-dev/framemesh/actions/workflows/verify.yml/badge.svg?branch=main" alt="verify"></a>
    <img src="https://img.shields.io/badge/Fiber%20Network-fnn%20v0.10.1-1f6feb" alt="Fiber Network fnn v0.10.1">
    <img src="https://img.shields.io/badge/CKB-Pudge%20testnet-3cc68a" alt="CKB Pudge testnet">
    <img src="https://img.shields.io/badge/Blender-4.5%20LTS-e87d0d?logo=blender&logoColor=white" alt="Blender 4.5 LTS">
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A522.18-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22.18 or newer">
  </p>
  <p>
    <a href="#status">Status</a> ·
    <a href="#how-it-works">How it works</a> ·
    <a href="#try-it">Try it</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#getting-started">Getting started</a> ·
    <a href="#blender-add-on">Add-on</a> ·
    <a href="#testing">Testing</a> ·
    <a href="#security-model">Security model</a> ·
    <a href="#documentation">Docs</a>
  </p>
  <img src="docs/assets/landing.png" alt="FrameMesh landing page: 24 frame slices resolve from noise to colour as each frame is verified" width="900">
</div>

## Why

Renting render power from strangers has a first-mover problem. If the artist pays first, the worker can return
a cheap fake: noise, or a low-resolution render scaled up. If the worker delivers first, the artist can take the
frames and not pay. Commercial farms solve this with prepaid credit, volunteer networks with points instead of
money.

FrameMesh shrinks the trust to one frame. Payment and delivery are one event: the Fiber preimage that settles a
frame's payment is the AES key of that frame. On the demo stand a frame costs 0.15 CKB.

## Status

Built for the *Show Me the Use Case: Fiber Network Product Hackathon*. Milestones M0 to M3 are done; the code
freeze was 2026-12-17 20:00 UTC. A public stand runs on the CKB Pudge testnet.

What works:

- A render job from the Studio, end to end on Pudge: five `fnn` v0.10.1 nodes, every frame paid
  Artist → Hub → Worker with a 5% hub fee, decrypted and checked in the browser.
- Three demo scenes, and upload of your own `.blend` (up to 25 MB, rendered in a sandbox).
- Chaos test: worker W2 cheats on command (garbage frame, low-sample upscale, wrong key); the circuit breaker
  cuts it off and the frame goes to another worker with a new secret tile.
- Pause, Resume and Cancel; ZIP and MP4 of the verified frames.
- CKB layer 1: a Stake Cell per worker, and the job receipt published to a Reputation Cell.
- The Blender add-on, and a recorded Pudge job that plays back in the browser with no backend.

Acceptance against the public stand: `npm run test:e2e`, 10 of 10 scenarios (2026-12-15); Studio browser
scenarios AC-23 (live flow) and AC-24 (attacks and pause), 6 of 6 including the L1 receipt (2026-12-17). The
evidence for every scenario is in [docs/state/MILESTONES.md](docs/state/MILESTONES.md).

### What is real and what is simulated

| Component | Status | Notes |
| --- | --- | --- |
| 5 `fnn` v0.10.1 nodes, channels, multi-hop, 5% hub fee | Real, Pudge testnet | Funding transactions in the explorer; the Hub peers with a public node |
| Blender Cycles render | Real | Rendered during the demo: 3 `blender -b` processes on the server, CPU |
| AES-256-GCM, `SHA-256(preimage)`, decryption | Real | WebCrypto in your browser; the authoritative check is the same code on the server |
| Checks, circuit breaker, 3 attacks | Real | A button turns the attack on: W2 starts cheating on command |
| Worker Stake Cell, Reputation Cell | Real, Pudge testnet | The coordinator signs reputation, not the worker; no slashing |
| Blender add-on | Real | The server decrypts and checks frames for it |
| Artist side | Simulated, hosted | The Artist node and its paying agent run on our server; your own CKB is not spent |
| Workers | Simulated, hosted | 3 of our containers on one server; in production, other people's machines |
| Channel rebalance | Service | Workers return CKB to the Artist so the demo does not stall |
| Money | Testnet | Test CKB with no monetary value |
| Recording | Recording | A real past render, checked again in the browser; no payments while watching |

The same table is on the site at `/guide`.

### Measured numbers

From the recorded Pudge job `pudge-1` that ships with the repo (`npm run metrics` prints this table):

| Stage | p50 | p95 |
| --- | ---: | ---: |
| Render (Blender, CPU) | 6124 ms | 8723 ms |
| Encrypt | 1 ms | 2 ms |
| Payment (`send_payment` → `Success`) | 530 ms | 550 ms |
| Verify (SSIM + tile) | 38 ms | 109 ms |

31 frame attempts, 30 verified (the rejected one is the `wrong_key` attack), average blob 150 KiB, total hub fees
0.2325 CKB. A separate 30-frame acceptance run on the stand (AC-17, 2026-12-15) measured render 8.4 s, payment
540 ms and verify 43 ms at p50, 30 of 30 verified.

### Known limits

- The artist's own wallet does not pay yet; a hosted agent on the Artist node does.
- Workers are our containers on one server. There is no public worker registry.
- No slashing: a cut-off worker loses access, its stake is not touched. The Reputation Cell is signed by the
  coordinator, not by the worker.
- CPU rendering only, one live job at a time; other jobs wait in a queue.
- The reference and the secret tile are rendered by the coordinator (see [Security model](#security-model)).
- The network block for uploaded scenes inside the worker container (AC-20) has no recorded evidence on the stand.

## How it works

For each frame `k`:

1. **Prepare.** The coordinator renders a small reference of the frame (128 px wide) and one secret 64×64 tile at
   the job's full quality. The worker never learns where the tile is.
2. **Render and encrypt.** The worker renders the frame with Blender Cycles and encrypts the PNG with
   AES-256-GCM under a fresh random 32-byte key, bound to `job_id:k:worker_node_id`.
3. **Invoice.** The worker creates a Fiber invoice on its own node with `payment_preimage = key` and
   `hash_algorithm: sha256`, and uploads only the ciphertext.
4. **Pay.** The artist's agent checks the invoice (amount, payee, hash algorithm, unused payment hash) and pays it
   over Fiber, Artist → Hub → Worker. The Hub keeps its fee as routing.
5. **Unlock.** Settling the payment returns the preimage to the payer. "The worker is paid" and "the artist can
   open the frame" are the same event; no arbiter is needed.
6. **Verify.** `SHA-256(preimage) = payment_hash`, then decrypt, then compare the frame with the reference (SSIM)
   and the secret tile (SSIM and sharpness). The browser repeats all of this itself with WebCrypto.
7. **Decide.** Pass: the worker gets its next frame. Fail: the circuit breaker cuts the worker off for the rest of
   the job, and the frame goes back to the queue with a new tile.

A worker never holds more than one frame that is paid but not yet verified, so a cheater can take at most the
price of one frame plus the hub fee. Pause stops the stream of payments; what was not spent stays in the
artist's channel, and there is nothing to refund.

```mermaid
sequenceDiagram
    participant C as Coordinator
    participant W as Worker + its fnn node
    participant H as Hub node
    participant A as Artist agent + Artist node
    participant B as Browser
    C->>W: assign frame k (seed, samples, size)
    W->>W: render, encrypt with key, new_invoice(preimage = key)
    W->>C: ciphertext + invoice
    A->>A: parse_invoice: amount, payee, sha256, unused hash
    A->>H: send_payment
    H->>W: forward payment (Hub keeps 5%)
    W-->>H: preimage
    H-->>A: preimage
    A->>A: check hash, decrypt, SSIM + secret tile
    C->>B: ciphertext, preimage, reference, tile
    B->>B: same checks with WebCrypto
    C->>W: pass: next frame / fail: circuit breaker
```

### Why Fiber

- A frame payment is sub-cent. A card's fixed minimum fee is about ten times that.
- The preimage reaches the payer privately inside the channel, so it can serve as a decryption key. Revealed on
  a public chain, it would let anyone decrypt the frames.
- The hub fee is native multi-hop routing; the hub holds no deposits.
- CKB layer 1 keeps only what must last: worker stakes and job receipts.

Fiber RPC used: `new_invoice` (worker); `parse_invoice`, `send_payment`, `get_payment` (artist agent);
`open_channel`, `list_channels`, `node_info` and others for setup and health. The full list is in
[docs/architecture/contracts/fnn-rpc.md](docs/architecture/contracts/fnn-rpc.md).

## Try it

On the public stand, or on a [local stand](#local-stand-no-coins):

| Route | What it is |
| --- | --- |
| `/` | Landing page |
| `/studio` | Pick a scene or upload a `.blend`, press **Render over Fiber** |
| `/recording` | Replay of the recorded Pudge job; no backend, no payments (`?speed=20` to fast-forward) |
| `/renders` | Renders from this browser, with losses, breaker trips and L1 receipts |
| `/network` | Nodes, channels and funding transactions of the stand |
| `/addon` | Download and set up the Blender add-on |
| `/guide` | A five-step judge checklist, real vs simulated, the metrics table |

A two-minute path through the Studio:

1. Press **Render over Fiber**. Frames arrive encrypted and unlock one by one as their payments settle.
2. Click a frame. The Inspector shows its checks and the receipt of its payment.
3. Open **Workers → Chaos test**, pick an attack and press **Inject on W2's next frame**. The circuit breaker
   trips and W2 is cut off.
4. **Pause** and **Resume**. Unspent CKB stays in your channel.
5. When the render is done, **Publish receipt** writes it to CKB L1 and links the transaction in the explorer.

<p align="center">
  <img src="docs/assets/studio.png" alt="Studio replaying the recorded Pudge job: circuit breaker banner for W2's wrong key on frame 1, 30 of 30 frames verified, Inspector showing the frame recomputed by W3 and its payment" width="900">
</p>

## Architecture

npm workspaces monorepo, TypeScript on Node 22 (run directly with `node file.ts`), React and Vite for the web
app, `node:http` and `ws` for the coordinator, `@ckb-ccc/ccc` for CKB L1.

| Path | Package | Role |
| --- | --- | --- |
| `packages/protocol` | `@framemesh/protocol` | Shared contract and the verifier: types, constants, AES-GCM, SHA-256, PNG decoder, SSIM and tile check, metrics. Same code in Node and the browser |
| `packages/fnn` | `@framemesh/fnn` | Thin JSON-RPC client for `fnn` nodes, channel setup, rebalance, a fake network for tests |
| `apps/coordinator` | `@framemesh/coordinator` | HTTP and WebSocket API, job queue, references and tiles, artist payment agent, circuit breaker, attacks, ZIP/MP4 output, L1 cells, recording, health |
| `apps/worker` | `@framemesh/worker` | Blender render in a sandbox, encryption, invoice, upload, attack modes |
| `apps/web` | `@framemesh/web` | Landing page, Studio, Renders, Network, Add-on and Guide pages; in-browser verification |
| `addon/` | | Blender add-on `framemesh_addon.py` (stdlib `urllib` only) and its Blender test |
| `scenes/` | | Three demo scenes (`.blend`) |
| `infra/` | | Docker Compose for the stand: five nodes, coordinator, workers, web, Caddy |
| `scripts/`, `e2e/` | | Live acceptance runner, metrics, recording export, Playwright scenarios |

Module boundaries are enforced by dependency-cruiser (`npm run arch`): apps never import each other, and
`@framemesh/protocol` depends on no other module.

## Getting started

### Prerequisites

- Node.js 22.18 or newer, npm.
- Blender 4.5 LTS (the images use 4.5.17), only for the local stand and the add-on test.
- ffmpeg, optional, for `output.mp4` on the local stand.
- Docker Compose v2, testnet CKB and a domain, only for the full stand on Pudge.

### Install, build, test

```sh
npm ci
npm run build
npm test
```

### Recording in the browser (no backend)

```sh
npm run dev -w @framemesh/web
# open http://localhost:5173/recording?speed=20
```

This plays the recorded Pudge job `pudge-1` with its real ciphertext and preimages. Decryption and every check
run in your browser; no request goes to an API.

### Local stand (no coins)

The real coordinator, three real workers with Blender, the Studio, and a simulated Fiber network, all on
127.0.0.1:

```sh
BLENDER_BIN=/path/to/blender FFMPEG_BIN=/usr/bin/ffmpeg node apps/coordinator/scripts/dev-stand.ts
```

It prints the coordinator and Studio addresses; Ctrl-C stops everything. In the simulated network payments
settle at once and the hub takes 1%. Without `FFMPEG_BIN`, `output.mp4` answers 503. Details:
[docs/modules/coordinator-stand.md](docs/modules/coordinator-stand.md).

### Full stand on Pudge

Five real `fnn` nodes, the coordinator, three workers and the Studio behind Caddy on one server. You bring the
keys and the testnet CKB; the repository never stores keys. Step by step: [infra/README.md](infra/README.md).

Every setting is listed in [.env.example](.env.example). The defaults that shape the demo:

```sh
PRICE_PER_FRAME_SHANNONS=15000000   # 0.15 CKB per frame (1 CKB = 100000000 shannon)
HUB_FEE_PPM=50000                   # 5% hub fee
SSIM_MIN=0.75                       # whole-frame check against the reference
TILE_SSIM_MIN=0.95                  # secret tile check
LAPLACE_RATIO_MIN=0.5               # tile sharpness, catches upscaled renders
JOB_RATE_PER_MIN=10                 # new jobs per minute per address
MAX_QUEUED_JOBS=16
```

## Blender add-on

`addon/framemesh_addon.py` sends the open scene to a stand and puts the verified frames back on disk. It uses
only Python's standard library and `bpy`.

1. Download it from the Studio (`/framemesh_addon.py`, linked on `/addon`) or take it from the repo.
2. In Blender: **Edit → Preferences → Add-ons → Install from Disk**, pick `framemesh_addon.py`, enable it.
3. Open **Render Properties → FrameMesh**, set **Coordinator URL** to the stand's address (default
   `http://localhost:8080`) and **Price per frame (CKB)** (default `0.15`).
4. Press **Render on FrameMesh**. The add-on uploads the scene, waits for the job, downloads `output.zip` and
   writes the PNGs to the scene's output path.

The stand accepts up to 48 frames, up to 256 Cycles samples and `.blend` files up to 25 MB. For the add-on the
server decrypts and checks the frames.

## Testing

```sh
npm test                               # unit and integration tests (vitest)
npm run lint                           # eslint
npm run arch                           # module boundaries (dependency-cruiser)

npx playwright install chromium        # once
npx playwright test                    # browser scenarios on the recording and a fake coordinator

npm run metrics                        # p50/p95 table of the recorded job
blender -b --factory-startup -t 2 --python addon/test_render.py   # add-on against a mock coordinator
```

Live scenarios against a running stand (the local stand prints both ports; for the public stand use its
`https://` address):

```sh
E2E_BASE_URL=http://127.0.0.1:<coordinator port> npm run test:e2e
E2E_BASE_URL=http://127.0.0.1:<studio port> npx playwright test e2e/ac-23.spec.ts e2e/ac-24.spec.ts --workers=1
```

Each Playwright file `e2e/ac-<n>.spec.ts` is one scenario from
[docs/spec/ACCEPTANCE.md](docs/spec/ACCEPTANCE.md). CI ([verify.yml](.github/workflows/verify.yml)) runs the
full gate `scripts/verify`, the README commands on a clean clone, and gitleaks on every pull request;
[images.yml](.github/workflows/images.yml) builds the stand images and runs the add-on test in real Blender.

## Security model

**What the browser verifies, for every frame:**

1. `SHA-256(preimage)` equals the `payment_hash` of the invoice that was paid.
2. AES-256-GCM decryption with that preimage as the key and `job_id:k:worker_node_id` as associated data.
   A wrong key or any changed byte fails the authentication tag.
3. The PNG is decoded in plain JavaScript, not Canvas, so the browser and the server reach the same verdict.
4. Whole-frame SSIM against the reference, downscaled to 128 px wide: at least 0.75.
5. The secret 64×64 tile: SSIM at least 0.95, and a Laplacian sharpness ratio of at least 0.5.

If the browser's verdict differs from the server's, the frame shows it.

**What a cheating worker can do:** take payment for one bad frame. That is the whole loss: the price of one
frame plus the hub fee, shown as Lost in the Studio and on Renders. It can also drop out mid-frame; that costs
the artist nothing, since nothing is paid before a frame arrives, and the coordinator requeues the frame.

**What it cannot do:**

- Get its next frame before the previous one passes.
- See the reference, the tile or its position. They never go to workers, and reach the browser only after the
  frame is paid. After a breaker trip the frame gets a new tile.
- Be paid through a bad invoice. A wrong amount, payee or hash algorithm, or a reused payment hash, is refused
  before any payment.
- Pass off noise (whole-frame check), a low-sample upscale (tile check) or a key that is not the preimage
  (authentication tag).

**What you still trust in this MVP:** the coordinator renders the reference and the tile and runs the paying
agent. The browser does not take the server's verdict on faith, but it does use the server's reference. Here
the coordinator sits on the artist's side and is hosted by us.

**Elsewhere:** before a frame is paid, only its ciphertext crosses the network. The `fnn` RPC is not exposed;
a worker sees only the coordinator and its own node. Uploaded scenes render with `--disable-autoexec` in a
container with memory, CPU and read-only limits. Keys live outside git, and CI runs gitleaks.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md) | Modules, boundaries, data flows, stack |
| [docs/architecture/contracts/](docs/architecture/contracts/) | Protocol contract and the `fnn` RPC contract |
| [docs/architecture/INVARIANTS.md](docs/architecture/INVARIANTS.md) | Rules, each with a machine check |
| [docs/architecture/adr/](docs/architecture/adr/) | Architecture decision records |
| [docs/modules/](docs/modules/) | One note per module: purpose, public API, details |
| [docs/spec/BRIEF.md](docs/spec/BRIEF.md) | Short version of the specification |
| [docs/spec/ACCEPTANCE.md](docs/spec/ACCEPTANCE.md) | Acceptance scenarios `AC-*` |
| [docs/spec/ASSUMPTIONS.md](docs/spec/ASSUMPTIONS.md) | Assumptions made where the spec was silent |
| [docs/state/MILESTONES.md](docs/state/MILESTONES.md) | Milestones, demo instructions, acceptance evidence |
| [infra/README.md](infra/README.md) | Building and running the stand on a server |

## License

The repository has no license file yet, so no license is granted for now.
