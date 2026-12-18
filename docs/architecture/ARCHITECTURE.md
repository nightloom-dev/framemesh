# framemesh architecture

> Modules, boundaries, data flows and stack. Changes to boundaries, contracts or dependencies go through an ADR (`adr/`).

## Stack

Node 22 + TypeScript (erasable, run with `node file.ts`), npm workspaces (ADR-0003); `node:http` + `ws`
(coordinator, ADR-0004, ADR-0016: no Fastify); React + Vite (web, ADR-0007); `fnn v0.10.1` on CKB Pudge,
`@ckb-ccc/ccc` (L1, ADR-0004); Blender 4.5 CPU; Docker Compose + Caddy on a single VPS; vitest, Playwright,
dependency-cruiser (ADR-0002).

## Modules

| Module | Purpose | Doc |
| --- | --- | --- |
| root | workspaces, TS, lint, vitest, Playwright, CI, `npm run` scripts | ADR-0003 |
| protocol | contract: types, shared constants (ADR-0015), `aad`, AES-GCM, SHA-256, merkle, PNG, SSIM, `verifyFrame`, `summarizeMetrics`, fixtures | `docs/modules/protocol.md` |
| web | landing `/`, Studio `/studio[/:id]`, recordings `/recording[/:run]`, Renders, Fleet & Network, Add-on (ADR-0023), `/guide`, in-browser frame verification, scene light (ADR-0024); image `apps/web/Dockerfile` | `docs/modules/web.md`, `web-site.md`, `web-light.md` |
| addon | `framemesh_addon.py` on `urllib` | `docs/modules/addon.md` |
| scenes | 3 demo scenes `.blend` | `docs/modules/scenes.md` |
| acceptance | `verify-e2e.ts`, `metrics.ts`, `export-replay.ts`, `e2e/` | script headers, `e2e/README.md` |
| fnn | thin JSON-RPC client for `fnn`; `setupChannels` for `npm run setup-channels`; `rebalance` (W→Hub→Artist) for `npm run rebalance` and the coordinator timer; `FakeFnn` (`/fixtures`) | `docs/modules/fnn.md`; `contracts/fnn-rpc.md` |
| coordinator | API/WS, queue and rate limit, `.blend` upload, reference renders, artist-agent, CB, rogue, `output.{zip,mp4}` (ffmpeg), L1 (`src/l1/`: Stake Cells, Reputation Cell, anchor), Replay recording, metrics, health, rebalance timer (`REBALANCE_INTERVAL_MS`, off by default) | `docs/modules/coordinator*.md` |
| worker | Blender render (sandbox for the uploaded scene), encryption, `new_invoice`, `PUT` blob, attacks, `render-cli` entry point | `docs/modules/worker*.md` |
| infra | compose, nodes, channels, Caddy, entry points `npm run register-workers` (Stake Cells) and `npm run rebalance` | `docs/modules/infra*.md` |

## Boundaries and contracts

- Packages talk only through the `@framemesh/<package>` entry points; apps do not import each other
  (INV-6…INV-13, dependency-cruiser; run the check in a directory with its own `npm ci` — ADR-0011).
- `@framemesh/protocol` is the contract of all sides (`contracts/protocol.md`, ADR-0005), a leaf of the graph, no Node API.
- `@framemesh/fnn` is server-only: coordinator, worker, infra scripts; web does not import it.
- `ws` and `@ckb-ccc/ccc` are only in `apps/coordinator` (ADR-0004); `@ckb-ccc/ccc` is imported by a single file, `src/l1/ccc-client.ts`.
- Process seams: coordinator HTTP and WS (`docs/modules/coordinator-http.md`), blob `ct‖tag`, `infra/network.json`,
  `replays/<run>/` — their types are in protocol. The entry point `node apps/worker/src/render-cli.ts` (JSON on stdin → PNG on stdout,
  ADR-0006) is a coordinator–worker seam outside protocol; format: `docs/modules/worker-render-cli.md`.
- INV-6…INV-11 are about imports. A test may read another module's file as data (`node:fs`); that is not a graph edge:
  protocol tests read `packages/fnn/fixtures/live/paid-pair.json` (AC-1) and
  `apps/web/public/replay/synthetic/metrics.jsonl`. Moving such a file breaks those tests.
- INV-9 checks only `src/` (an import from `<workspace>/test/` is also a violation, ADR-0011): dev tools outside it use fixtures and fakes legitimately
  (`apps/coordinator/scripts/dev-stand.ts` — `FakeFnn`, `apps/web/scripts/make-synthetic-replay.ts`).
- INV-6 does not check the `scripts/` and `e2e/` scripts; of the workspaces they import only `@framemesh/protocol`.
  Exceptions are three thin entry points: `scripts/setup-channels.ts` → `packages/fnn/scripts/setup-channels.ts`,
  `scripts/register-workers.ts` → `apps/coordinator/scripts/register-workers.ts` (logic in `apps/coordinator/src/l1/`),
  `scripts/rebalance.ts` → `packages/fnn/scripts/rebalance.ts` (logic in `packages/fnn/src/rebalance.ts`).

## Data flows

```
web ──HTTP/WS──▶ coordinator ──WS /ws/worker──▶ worker ─▶ Blender ─▶ AES-GCM ─▶ fnn Wi new_invoice
                     │  ▲                          └── PUT blob ct‖tag ──▶ coordinator
                     │  └─ artist-agent: parse_invoice → send_payment (Artist→Hub→Wi) → preimage
                     └─ verifyFrame (protocol) → frame_verified / circuit_breaker → web (re-verification)
```

Frame: `assign` → render → encryption with key = preimage → invoice → `frame_ready` → invoice checks →
payment → preimage → `verifyFrame` → PASS (next frame to the worker) or CB (ban, frame back to the queue with a new
tile). Until `frame_paid(k)` only `ct‖tag` goes out.

Reference render and frame tile: coordinator runs the worker module's `render-cli` as a child process, checks the PNG with
`decodePng` and serves `FrameRefs` (`GET /api/jobs/:id/refs/:k?h=`) only after `frame_paid`. Browser:
`useFrameVerification` (web `src/verify/`) fetches the blob and refs via `JobSource` and calls `verifyFrame` itself.

Custom scene: Studio or add-on → multipart `POST /api/jobs` (`blend`, `frames`, `price`, `width`, `height`, `spp`;
ADR-0009) → `assign.scene = 'upload'` → the worker fetches the file via `GET /api/jobs/:id/scene` with a token and renders it in
the Blender sandbox (`docs/modules/worker-blender.md`); reference renders of the same scene go through `render-cli` (ADR-0006).

Final output: PASS frames → `GET /api/jobs/:id/output.zip` and `output.mp4` (ffmpeg in the coordinator image) — Studio and
add-on (it polls `GET /api/jobs/:id` until `done`); `POST /api/jobs/:id/anchor` → Reputation Cell via
`@ckb-ccc/ccc`, status in `JobInfo.anchor`. Worker Stake Cells are created by `npm run register-workers`.

Replay: coordinator writes `replays/<run>/` (format: `contracts/protocol.md`; at the end of a job also `output.{zip,mp4}`) → `npm run export-replay -- <run>`
copies it to `apps/web/public/replay/<run>/` and makes it the default recording (`/replay/index.json`: `default`,
`outputs`) → web at `/recording` reads it
as static files via `createReplaySource` (same `JobSource` interface), no backend. `npm run metrics` and `/guide`
compute the summary with `summarizeMetrics`.

Rebalance: `npm run rebalance` or the coordinator timer (`REBALANCE_INTERVAL_MS`; a pass runs only when there is no
active job) → `rebalance()` from `@framemesh/fnn`: workers pay Artist back W→Hub→Artist if its balance in
the channel to Hub is below `ARTIST_MIN_BALANCE_SHANNONS`.

Stand: Caddy (`infra/Caddyfile`) — `/api/*`, `/ws/jobs/*` → coordinator, everything else → `web:80` (service
`web` from `apps/web/Dockerfile`, also serves `framemesh_addon.py`). `/ws/worker` is not exposed.

## Decisions

See `adr/`: 0001 — decisions are recorded as ADRs; 0002 — toolchain; 0003 — monorepo and boundaries; 0004 — `ws` and
`@ckb-ccc/ccc`, coordinator only; 0005 — protocol contract v0; 0006 — coordinator produces reference renders by running
the `apps/worker` command-line entry point as a child process (no import between apps); 0007 — web stack; 0009 — protocol
v0.1 (optional fields, strict `decodePng`, INV-9 on fixtures and fakes); 0011 — the boundary check does not go blind
(INV-12, `test/` in INV-9); 0013 — doubles in `apps/*` under INV-9, an external package only from its own manifest
(INV-13); 0015 — protocol v0.2: shared contract constants instead of copies in modules; 0016 — coordinator on
`node:http` without Fastify; 0017 — documentation and code comments in English; 0019 — every web network request has a
deadline and cancellation, `fetch` only in four places (INV-14); 0021 — site structure: landing, an app built from
pages, routing in our own code, no login; 0023 — Studio structure and routes (replaces the routes of 0021);
0024 — design system and scene light. Numbers 0008, 0010, 0012, 0014, 0018, 0020 and 0022 do not exist.
