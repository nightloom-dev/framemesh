# FrameMesh

A Blender render farm where every frame is paid for separately over the Fiber Network, on the CKB Pudge testnet.

Built for the Nervos Fiber hackathon.

## The problem

Renting render power from strangers: who goes first, the money or the frames?

If the artist pays first, a worker can return a cheap fake. It can be a low-resolution render scaled up, noise, or nothing. If the worker delivers first, the artist can take the frames and not pay. Today a middleman closes this gap: prepaid credits at a commercial farm, an escrow with manual approval, or points instead of money. Each one adds a deposit, a delay or a party you must trust.

FrameMesh shrinks the trust to one frame. On our stand a frame costs 0.15 CKB.

## How it works

1. The coordinator gives frame `k` to a worker. It also renders a small reference of that frame and picks one secret 64x64 tile. The worker does not know where the tile is.
2. The worker renders the frame with Blender Cycles. It encrypts the PNG with AES-256-GCM under a fresh 32-byte key. It creates a Fiber invoice whose **preimage is that key**. It uploads only the ciphertext.
3. The artist's agent checks the invoice (amount, payee, hash algorithm, not seen before) and pays it over Fiber, routed Artist -> Hub -> Worker. The Hub takes a 5% fee.
4. Paying the invoice reveals the preimage. "The worker is paid" and "the artist can open the frame" are one event. No arbiter is needed.
5. The agent checks `SHA-256(preimage) = payment_hash`, decrypts the frame and verifies it. First it compares the frame to the reference (SSIM, at least 0.75). Then it checks the secret tile (SSIM at least 0.95, plus a sharpness check that catches upscaled renders).
6. The browser repeats the decryption and the verification with WebCrypto on the same bytes. The verdict does not rest on our server's word.
7. **Pass:** the worker gets the next frame. **Fail:** the Circuit Breaker removes the worker for the rest of the job. The frame goes to another worker with a new secret tile.

A worker holds at most one frame that is paid but not yet verified. So the most a cheater can take is the price of one frame.

**Pause and Resume.** Pause stops the stream of payments. What was not spent stays in the artist's channel. There is nothing to refund.

**Receipt on L1.** CKB layer 1 is used only for what must last. Each worker has a Stake Cell. When a job finishes, its receipt is anchored in a Reputation Cell.

## Live demo

- Stand: https://framemesh.nightloom-dev.com
- App: https://framemesh.nightloom-dev.com/app
- Guide: https://framemesh.nightloom-dev.com/guide (a 2-minute judge checklist, and what is real vs simulated)

What to click:

1. **New render** (`/app/new`): start a job. Frames arrive and are paid one by one. Channel balances move.
2. Open a frame in the **Inspector**: your browser decrypts it and checks `SHA-256(preimage) = payment_hash`. Funding transactions open in the Pudge explorer.
3. Press **Inject Rogue Worker**: worker W2 starts cheating, the Circuit Breaker trips on its first bad frame, and the frame goes to another worker.
4. **Pause** and **Resume** the job.
5. After the job finishes, follow the **Anchor** link: the receipt is a fresh transaction on Pudge.
6. Optional: upload your own `.blend` scene, or submit from Blender with the add-on (`/app/addon`).
7. Don't want to wait? **Renders -> Replay** plays back a recorded real job. It is re-verified in your browser and makes no payments.

Measured on the stand (one shared 2-core server, CPU rendering, 30 frames): render 8.4 s median, payment 540 ms median, verification 43 ms median, 30 of 30 frames passed.

## What is real and what is simulated

Real, on Pudge Testnet:

- five `fnn` v0.10.1 nodes and four channels (artist to hub, hub to each of three workers);
- multi-hop payments with a 5% hub fee;
- the preimage-as-key exchange;
- the worker Stake Cells and the Reputation Cell.

Real, off-chain:

- Blender Cycles rendering during the demo;
- AES-256-GCM and SHA-256 checks, also in the judge's browser;
- the verifier, the Circuit Breaker and three attack modes (wrong key, garbage, upscaled render);
- the Blender add-on, upload of your own `.blend`, zip and mp4 of a finished job.

Simulated or a service step:

- The artist side. The artist's node and its paying agent run on our server. The judge's own wallet does not pay.
- The workers. They are three of our containers on one server, not other people's machines.
- Channel rebalancing. A service returns test CKB from the workers to the artist so the demo does not run dry.
- Slashing. There is none: a cut-off worker loses access, but its stake is not touched.
- Money. All of it is test CKB with no value.
- Replay. It is a recording of a real past run.

## Architecture

npm workspaces monorepo, TypeScript on Node 22, React + Vite for the web app.

| Module | What it does | Docs |
| --- | --- | --- |
| `packages/protocol` | Shared contract: types, AES-GCM, SHA-256, PNG, SSIM, the verifier | [protocol](docs/modules/protocol.md) |
| `packages/fnn` | Thin JSON-RPC client for the Fiber node, channel setup, rebalance | [fnn](docs/modules/fnn.md) |
| `apps/coordinator` | API and WebSocket, queue, references, paying agent, Circuit Breaker, L1 cells, recording | [coordinator](docs/modules/coordinator.md) |
| `apps/worker` | Blender render, encryption, invoice, attack modes | [worker](docs/modules/worker.md) |
| `apps/web` | Landing, app (Studio, Inspector, Replay), `/guide`, in-browser verification | [web](docs/modules/web.md) |
| `addon/` | Blender add-on that submits the open scene | [addon](docs/modules/addon.md) |
| `infra/` | Docker Compose for the whole stand, Caddy, channel scripts | [infra](infra/README.md) |

More: [architecture](docs/architecture/ARCHITECTURE.md), [invariants](docs/architecture/INVARIANTS.md), [spec](docs/spec/SPEC.md), [acceptance table](docs/spec/ACCEPTANCE.md), [milestones](docs/state/MILESTONES.md). Most internal docs are written in Russian.

## Run it locally

Node 22.18+ is required. Blender 4.5 LTS is needed only for the local stand and the add-on test.

```sh
npm ci
npm run build
npm test
```

Replay in the browser, no backend. This plays a recorded job with real ciphertext, preimages and verification:

```sh
npm run dev -w @framemesh/web
# open http://localhost:5173/app/replay   (add ?speed=20 to fast-forward)
```

Local stand without coins: the real coordinator, three real workers with Blender, a simulated Fiber network. It prints the Studio address.

```sh
BLENDER_BIN=/path/to/blender FFMPEG_BIN=/usr/bin/ffmpeg node apps/coordinator/scripts/dev-stand.ts
```

Tests:

```sh
npx playwright install chromium      # once
npx playwright test                  # browser scenarios on the recorded job
E2E_BASE_URL=http://127.0.0.1:<coordinator port> npm run test:e2e   # live scenarios against a stand (API)
npm run metrics                      # p50/p95 table of the recorded run
```

The Blender add-on is `addon/framemesh_addon.py` (Edit -> Preferences -> Add-ons -> Install from Disk). The Studio also serves it at `/framemesh_addon.py`.

To run the full stand with real Fiber nodes on Pudge, see [infra/README.md](infra/README.md). You must bring your own keys and test CKB. The repository never stores keys.

## Limits and roadmap

Known gaps:

- The artist's wallet does not pay yet. Our hosted agent does.
- Workers are our own containers. There is no public worker registry.
- No slashing. The Stake Cell is a base for reputation only.
- The Reputation Cell is signed by the coordinator, not by the worker.
- The sandbox network limit for uploaded scenes (AC-20) has no recorded evidence on the stand yet.
- The price estimate on New render uses a default per-frame price. The exact price needs a change to the network info contract.
- The Payments table on a 375 px screen was not re-checked after the latest UI change.
- Rendering is CPU only, on one shared 2-core server.
- No user validation with real artists yet.

Next:

- the artist pays from their own wallet and node;
- workers join from their own machines through a public registry backed by the Stake Cell;
- GPU rendering and tiled frames for heavy scenes;
- penalties for a cut-off worker;
- mainnet with a stablecoin (UDT) channel, so prices are quoted in dollars.

## License

The repository does not contain a license file yet, so no license is granted for now.
