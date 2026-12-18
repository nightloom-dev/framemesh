# Milestones

A milestone = a vertical slice that can be run and looked at. The current one has `status: active`.
Statuses: planned · active · demo (waiting for gates) · done. Gates are off (hackathon): the demo is a
`to:human` message. Deadlines and the split — `docs/spec/PHASE0.md` §2, §6.

## M0: Monorepo, contract v0, probes, compose — status: done (naezo's half closed 13.12; unwinned's probes — 14.12: framemesh-f9q.7, .8, .9, .11)

- Epic: framemesh-f9q (deadline 2026-12-14 06:00Z)
- Gates: none (`gates = false`)
- Goal: monorepo root, `protocol` contract v0, `fnn`/Blender/ccc and protocol probes, compose with 5 nodes.
- Scenarios: AC-0.1, AC-0.2, AC-0.3.
- Demo criteria: `scripts/verify` green on main locally and in CI; `contracts/protocol.md` and
  `contracts/fnn-rpc.md` agreed by the leads; probe notes in `docs/architecture/contracts/`; assumptions
  from `ASSUMPTIONS.md` shown.
- How to run the demo (naezo's half):
  `npm ci && scripts/verify` — green gate (AC-0.1); `npx vitest run packages/protocol` — contract fixtures and
  crypto (AC-0.3); `npx playwright test e2e/probe-m0.spec.ts` — WebCrypto, `DecompressionStream` and
  `routeWebSocket` probes; `blender -b --factory-startup -t 2 --python addon/test_render.py`
  (Blender 4.5.17) — the add-on against a coordinator mock. Contract: `docs/architecture/contracts/protocol.md`.
- unwinned's half: probes with measurements — `docs/modules/fnn-live.md` (live `fnn v0.10.1` nodes on Pudge: channels,
  a payment through the Hub at 5 %, preimage; node requests and responses — `packages/fnn/fixtures/live/`),
  `docs/modules/worker-blender-probe.md` (Blender 4.5.17), `docs/modules/coordinator-l1.md` (`ccc` on Pudge);
  `npx vitest run packages/fnn` — the client against live node responses; compose —
  `docker compose -f infra/docker-compose.yml --env-file <env> config -q` and
  `npx vitest run apps/coordinator/test/infra-compose.test.ts`.
- New assumptions: A-1…A-5
- Arch audit report: —

## M1: One job end to end on Pudge, frames are decrypted in Studio — status: done (15.12: acceptance on the Pudge stand is green; after submission: framemesh-920.12, .51, .65)

- Epic: framemesh-920 (deadline 2026-12-15 12:00Z)
- Scenarios: AC-1…AC-4, AC-7, AC-8, AC-31, AC-32.
- Demo criteria: a 10-frame job on Pudge from Studio to a decrypted timeline; the verifier on
  test vectors from three scenes; clean clone.
- How to run the demo (naezo's half; the live stand is the next item):
  Replay without backend — `npm ci && npm run dev -w @framemesh/web`, open `/app/replay` (recording
  `pudge-1` is a real job on Pudge: 30 frames, W2 with a foreign key on frame 1, Circuit Breaker, reassignment,
  video and ZIP; `?speed=20` — fast; `/app/replay/synthetic` — a synthetic recording from the tests, 12 frames);
  verifier — `npx vitest run packages/protocol` (15 vectors on frames of three scenes) and
  `npx playwright test e2e/ac-3.spec.ts` (Node and Chromium agree to within 1e-9); UI scenarios —
  `npx playwright test` (AC-22, AC-25, AC-26, AC-28, AC-29); local stand without coins (real
  coordinator, workers and Blender, a fake Fiber network) — `node apps/coordinator/scripts/dev-stand.ts`;
  recording metrics — `npm run metrics`. Live scenarios against the stand (ports are printed by `dev-stand.ts`):
  `E2E_BASE_URL=<coordinator> npm run test:e2e` (AC-7…AC-12, AC-15, AC-21; AC-17 — with
  `E2E_REPLAY_DIR=<coordinator recordings directory>`) and `E2E_BASE_URL=<Studio> npx playwright test
  e2e/ac-23.spec.ts e2e/ac-24.spec.ts --workers=1`.
- Demo on the live stand (unwinned's half): the stand is `infra/docker-compose.yml` on a single server: five
  `fnn v0.10.1` nodes on Pudge, the coordinator, three workers with Blender 4.5 and Studio behind Caddy; only 443 is
  open to the outside. Starting from scratch — `docs/modules/infra.md` ("Running on the server"), channels —
  `docs/modules/infra-channels.md`. The stand address is in bd (framemesh-wisp-upj); it will appear in the README by
  submission. M1 demo: open the stand address, scene `neon-fiber-crystal`, 10 frames, Start — a timeline of 10
  decrypted frames, each paid through the Hub (5 % fee). Acceptance against the stand:
  `E2E_BASE_URL=https://<stand address> CKB_RPC_URL=https://testnet.ckb.dev/ npm run test:e2e` (AC-7…AC-13, AC-15,
  AC-16, AC-21). State as of 15.12 07:15Z: the stand runs `917daf9` (product code matches main), L1 is enabled.
  Green against the public address: `npm run test:e2e` — 10 of 10 (AC-7…AC-13, AC-15, AC-16, AC-21; a 10-frame
  job — 54 s, the anchor on chain — 102 s), AC-17 with the recordings directory, and the browser tests
  `e2e/ac-23.spec.ts`, `e2e/ac-24.spec.ts` — 6 of 6. The job recording in the Replay directory includes
  `output.zip` and `output.mp4`.
- New assumptions: A-6…A-9 (16 spp + OIDN reference render and thresholds; upscale ×3 and the `neon` scene for
  AC-11; 384×216 scenes; `max_fee_rate`)
- Arch audit report (naezo, 14.12): boundaries on main are respected (`npm run arch` is green; in a worktree without
  its own `node_modules` the `@framemesh/*` import rules are blind — framemesh-920.63), the protocol public API
  matches the contract. Discrepancies: the coordinator does not check `aad` (framemesh-920.59),
  `contracts/fnn-rpc.md` is missing (framemesh-920.61), `node:http` instead of Fastify without an ADR
  (framemesh-920.62). Documents updated (PR #88). Closed 14.12: the `contracts/fnn-rpc.md` contract (#130),
  ADR-0016 (#131).

## M2: Attacks and CB, pause, L1, upload, sandbox — status: done (15.12: tasks closed; attacks, pause and anchor on L1 verified on the Pudge stand)

- Epic: framemesh-hez (deadline 2026-12-16 18:00Z)
- Scenarios: AC-5, AC-6, AC-9…AC-15, AC-19…AC-22, AC-24, AC-25.
- Demo criteria: three attacks on W2 are caught by the CB and visible in the UI; Pause/Resume/Cancel; anchor on L1;
  `.blend` upload in the sandbox.
- How to run the demo (naezo's half; sandbox, L1 and stand — `docs/modules/coordinator*.md`, `infra/README.md`):
  by hand in Studio (the Pudge stand or `node apps/coordinator/scripts/dev-stand.ts`): Start → after the first frame,
  the Inject Rogue Worker button (`wrong_key`, `garbage`, `upscale`) → a Circuit Breaker banner with the reason, W2
  cut off, the frame reassigned, the job runs to the end; Pause — 10 s without payments, Resume, Cancel; after
  `done` — Anchor → a link to Pudge Explorer (needs L1: without the coordinator key the route responds 503);
  Upload — your own `.blend`.
  Automated: `E2E_BASE_URL=<Studio> npx playwright test e2e/ac-24.spec.ts --workers=1` (AC-24);
  `E2E_BASE_URL=<coordinator> CKB_RPC_URL=<Pudge RPC> npm run test:e2e` (AC-9…AC-13, AC-15, AC-21; AC-13
  is marked skipped when the stand has no L1); without a stand — `npx playwright test e2e/ac-22.spec.ts
  e2e/ac-25.spec.ts` (only ciphertext before payment; the verdict mismatch is visible) and `npx vitest run`
  (AC-5, AC-6, AC-19, AC-20 — coordinator and worker tests). AC-14 (Stake Cells) — evidence from the stand in
  framemesh-920.25: worker addresses are not published externally.
- New assumptions: A-10 (coordinator key as a file)
- Arch audit report: shared with M3, see below.

## M3: Replay, /guide, add-on, metrics, rebalancing, UI layout — status: done (17.12: tasks closed, live run on the public stand is green; after submission: framemesh-ykp.13, .32, .40)

- Epic: framemesh-ykp (deadline 2026-12-17 20:00Z, code freeze)
- Scenarios: AC-16…AC-18, AC-23, AC-26…AC-30, AC-33.
- Demo criteria: Replay without backend with real crypto; `/guide`; add-on; metrics on 30 frames;
  rebalancing; a run on a clean clone.
- How to run the demo (naezo's half; rebalancing and the stand ready for judging — the next item):
  the site (ADR-0021, 16.12) — landing `/`, the app `/app` (Overview, New render `/app/new`, Renders, job page
  `/app/renders/<id>`, Network, Add-on) and `/guide`; there is no login (account "Demo artist · simulated"), old
  links `/?mode=replay` and `/?job=<id>` redirect to the new addresses;
  Replay — `npm ci && npm run dev -w @framemesh/web`, `/app/replay` (decryption and verification run in the
  browser, no API requests); `/guide` — the judge's path and the recording's metrics table; add-on —
  `addon/framemesh_addon.py` (Blender 4.5: Install from Disk, coordinator address, Render on FrameMesh;
  `docs/modules/addon.md`); live flow —
  `E2E_BASE_URL=<Studio> npx playwright test e2e/ac-23.spec.ts --workers=1` (AC-23: first frame ≤ 5 s,
  mosaic → frame, Inspector, MP4 and ZIP, Anchor); metrics on 30 frames —
  `E2E_BASE_URL=<coordinator> E2E_REPLAY_DIR=<recordings directory> npm run test:e2e` (AC-17; AC-16 — the stack
  ports are closed from outside — only against the public https address) and
  `npm run metrics`; a Replay recording from a run — `npm run export-replay -- <run>`; without a stand —
  `npx playwright test` (AC-26…AC-29) and `scripts/verify` on a clean clone (AC-31).
- unwinned's half (framemesh-ykp.4): rebalancing — reverse payments W → Hub → Artist, marked as a stand service
  (SPEC §11). By hand, while there are no jobs: `dc --profile setup run --rm channels node packages/fnn/scripts/rebalance.ts
  --dry-run` (without the flag it pays; `dc` and the `ARTIST_MIN_BALANCE_SHANNONS` threshold — `infra/README.md`);
  automatically, on a coordinator timer — `REBALANCE_INTERVAL_MS` (disabled on the stand). Live on 14.12: the Artist
  balance went 748.64 → 885.93 CKB in three payments. Metrics on 30 frames from the stand (AC-17, 15.12): Render
  p50 8.4 s / p95 9.7 s; Encrypt 1 / 4 ms; Payment 540 / 564 ms; Verify 43 / 113 ms; 30 of 30. Five tabs on one
  job (15.12): all get the same stream of 55 events, late ones receive the history. The Replay recording from the
  stand `pudge-1` (15.12, 30 frames, `wrong_key` attack, 11 MB with video and ZIP) is the default recording; its
  margins over the thresholds: SSIM ≥ 0.878 (threshold 0.75), tile ≥ 0.9957 (0.95), Laplacian ratio ≥ 0.998 (0.5).
- New assumptions: A-13 (SPEC §9.1 describes a single screen; the site is split into pages per ADR-0021 — decision
  by naezo's human, 16.12).
- M2 and M3 arch audit report (naezo, 14.12, base 8cc7cb8): boundaries are respected (`npm run arch`, 216 modules;
  INV-3, INV-6, INV-9…INV-11 were checked with forbidden imports in a copy — they turn red). Contracts match the
  code both ways: 12 HTTP routes and 2 WS of the coordinator, coordinator↔worker messages, ADR-0009 fields,
  protocol exports; dependencies are within `deps.allow`; `.env.example` covers the code; no keys in the repo.
  Discrepancies: the AC-32 test did not see variables read through config helpers (framemesh-ykp.15 — closed
  by this same PR); nobody puts `output.mp4`/`output.zip` into the Replay recording (framemesh-ykp.16, unwinned);
  a fake in `apps/*/src` was reachable from prod, and an external package from another workspace (ADR-0013: INV-9
  broadened, new INV-13); contract literals are duplicated across modules — the worker list, the `job_id`
  template, rogue modes, the `.blend` size limit, the Replay index type (framemesh-ykp.17, decision on
  protocol v0.2). Open since M1: framemesh-920.61, framemesh-920.62. Documents updated: ARCHITECTURE.md
  (modules, the "custom scene" and "final output and anchor" flows, ADR-0011/0013), `docs/modules/web.md`.
- M3 final arch audit report (naezo, 15.12 17:18Z, delta 8cc7cb8..d2ccf71 — 49 commits): boundaries are
  respected (`npm run arch`, 229 modules; manifests and `deps.allow` unchanged). Contracts match the code:
  coordinator routes, coordinator↔worker messages, the Replay recording format (`index.json` = `ReplayIndex`),
  `.env.example`; ADR-0015 constants in the coordinator, worker and fnn `src/` come from protocol. The ADR-0017
  translation did not change meaning (identifiers and numbers checked). Discrepancies: a copy of the role list in
  `apps/web/src/ui/TopologyBar.tsx` and `scripts/verify-e2e.ts` (ADR-0015; fixed by this same PR); web POST requests
  and `metrics.jsonl` on `/guide` without a timeout, the text "25 MB" bypassing `MAX_BLEND_BYTES` (framemesh-ykp.39);
  ARCHITECTURE.md and `docs/modules/web.md` lagged behind the code (updated: rebalancing in fnn and the coordinator
  timer, `output.*` in the Replay recording, the sources layer and the check store); `docs/modules/_template.md` and
  `contracts/README.md` translated. Proposal: the rule "a web request goes only through `withTimeout`" has been
  broken for the third time — make it an invariant with a machine check (ADR-0019, after framemesh-ykp.39). Not
  translated (unwinned's half, agreed): `contracts/fnn-rpc.md` and 21 module notes; three are at the 8000-character
  limit (`coordinator-http`, `worker-blender`, `infra`). framemesh-920.61 and framemesh-920.62 are closed.
- Delta to the M3 arch audit (naezo, 17.12 15:30Z, d2ccf71..7b33e78 — 19 commits: site structure per ADR-0021,
  theme and job page, #179 and #180): boundaries are respected (`npm run arch`, 279 modules); manifests and
  `deps.allow` unchanged. Web uses no new coordinator routes (the same `/api/jobs`, `/api/frames`, `/api/network`,
  `/api/demo/rogue`, `/ws/jobs`, `/replay`); the contracts have only the ADR-0017 translation (`contracts/README.md`,
  `fnn-rpc.md`). New INV-14 (ADR-0019: `fetch` in web only in the listed files and with a timeout) — machine-checked
  by `apps/web/src/requests.arch.test.ts`. ARCHITECTURE.md, `docs/modules/web.md` and `web-site.md` describe
  the pages, the shell and the routes. No discrepancies.

## Acceptance: what confirms each scenario (as of 17.12 15:30Z)

"verify" — a `scripts/verify` step (locally and in CI on every PR); "stand" — the public Pudge stand, real
Fiber payments and L1; the date is the last green run.

| Scenarios | Confirmed by |
| --- | --- |
| AC-0.1, AC-31, AC-32 | verify and CI: gate, build on a clean clone, gitleaks, environment variables test |
| AC-0.2, AC-0.3, AC-1, AC-2, AC-4, AC-5, AC-6 | verify: unit tests of `packages/fnn`, `packages/protocol`, coordinator |
| AC-3, AC-22, AC-25…AC-29, AC-33 | verify: Playwright (`e2e/ac-*.spec.ts`), Replay — on the recording of the real job `pudge-1` |
| AC-7…AC-13, AC-15, AC-16, AC-21 | stand: `npm run test:e2e`, 10 of 10 (unwinned, 15.12 07:13Z); AC-7, AC-13, AC-16 rerun (naezo, 15.12 13:51Z) |
| AC-14 | stand, by hand: repeated `register-workers` and cells under the workers' lock (unwinned, 14.12 17:13Z, framemesh-920.25); no automated scenario — worker addresses are not published externally |
| AC-17 | stand: `npm run test:e2e` with the recordings directory, 30 of 30 (unwinned, 15.12 05:28Z); table — `npm run metrics` and `/guide` |
| AC-18 | stand, by hand: three reverse payments, Artist balance 748.64 → 885.93 CKB (unwinned, 14.12 23:12Z); timer — unit tests; no live automated scenario |
| AC-19, AC-20 | verify: unit tests of argv and the render timeout; probes with real Blender — `apps/worker/src/blender.probe.ts`; container limits — `infra/docker-compose.yml`; the ban on network access from the worker container on the stand is not recorded as separate evidence |
| AC-23, AC-24 | stand: Playwright in a real browser on the site pages (ADR-0021), 6 of 6 including Anchor on L1 — stand build d782d94 (naezo, 17.12 15:28Z); before the switch to pages — 6 of 6 (unwinned, 15.12 07:04Z; naezo, 15.12 13:48Z) |
| AC-30 | by hand: add-on from main in Blender 4.5 against the stand — 6 frames downloaded in 19 s (naezo, 14.12); CI job with Blender — panel registration and the operator against a fake coordinator |

