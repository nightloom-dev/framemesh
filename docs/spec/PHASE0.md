# Phase 0 and start: FrameMesh

Assignment from the human (owner) to the leads `naezo` and `unwinned`. The spec is consolidated in
`docs/spec/{SPEC,BRIEF,INDEX,ACCEPTANCE,CONFLICTS}.md`, sources are in `docs/spec/sources/`. Read BRIEF, then the
sections listed in INDEX. The initial assumptions are in SPEC, marked "(assumption)"; `ASSUMPTIONS.md` holds only
new ones.

## 1. Modules and OWNERS

`verify` treats any path under the neighbour machine's path as foreign, so paths are not nested: the `fnn` client
is a separate package `packages/fnn`, not a folder inside `protocol`. `scripts/` also holds Longhaul files
(`verify`, `hydrate`, `bd`, `land` — do not touch), so our scripts are listed file by file.

```
root         naezo  package.json tsconfig.base.json eslint.config.js .github/ .longhaul/verify.toml
protocol     naezo  packages/protocol/
web          naezo  apps/web/
addon        naezo  addon/
scenes       naezo  scenes/
acceptance   naezo  scripts/verify-e2e.ts scripts/metrics.ts scripts/export-replay.ts
fnn          unwinned  packages/fnn/
coordinator  unwinned  apps/coordinator/
worker       unwinned  apps/worker/
infra        unwinned  infra/ scripts/setup-channels.ts scripts/register-workers.ts scripts/rebalance.ts
```

Shared: `e2e/` (Playwright, written by naezo), `docs/`, `package-lock.json`, `.env.example`, `README.md`.
naezo adds `npm run …` for all SPEC §3.2 scripts to the root `package.json` in M0. ADR numbers: naezo —
odd, from 0003; unwinned — even, from 0004.

## 2. Splitting the work

Estimates are in agent-hours (ah): worker sessions including review, excluding lead work.

| # | Piece | Module | Milestone | ah |
| --- | --- | --- | --- | --- |
| N1 | Root: workspaces, TS, lint, vitest, Playwright, `verify.toml`, CI | root | M0 | 3 |
| N2 | Contract v0: SPEC §6 types, fixtures, `aad`, blob, crypto, `verifyFrame` stub | protocol | M0 | 5 |
| N3 | Verifier: PNG decode, SSIM, tile, Laplacian (AC-2, AC-3) | protocol | M1 | 5 |
| N4 | Studio: WS, Topology Bar, scenes and upload, timeline, decryption; Replay engine as a mock | web | M1 | 10 |
| N5 | 3 demo scenes, 1.5–3 s per frame | scenes | M1 | 4 |
| N6 | Live e2e: AC-7, AC-8 (M1), AC-9…AC-15 (M2) | acceptance | M1–M2 | 5 |
| N7 | Inspector, attacks, CB, tiles side by side, Pause, balances, finale, anchor | web | M2 | 8 |
| N8 | Playwright: AC-22…AC-29 | acceptance | M2–M3 | 4 |
| N9 | `/guide`, SPEC §11 table, `export-replay.ts`, Replay without backend | web, acceptance | M3 | 5 |
| N10 | Add-on (AC-30) | addon | M3 | 4 |
| N11 | UI polish, threshold calibration from a recording, `metrics.ts` | web, protocol, acceptance | M3 | 5 |
| A1 | `fnn` probe (item 5), `packages/fnn` client, `fnn-rpc.md`, fixtures | fnn | M0 | 4 |
| A2 | Blender and `@ckb-ccc/ccc` probes (item 5) | worker, coordinator | M0 | 2 |
| A3 | Compose: 5 nodes, SPEC §3.3 networks, Caddy, healthcheck, deploy | infra | M0–M1 | 6 |
| A4 | `setup-channels.ts`, `network.json` | infra | M1 | 3 |
| A5 | Worker: WS, Blender runner, AES-GCM, `new_invoice`, blob `PUT` | worker | M1 | 6 |
| A6 | Coordinator: jobs, queue, lock, HTTP, WS, event history | coordinator | M1–M2 | 7 |
| A7 | Reference renders and tiles | coordinator | M1 | 3 |
| A8 | artist-agent: invoice checks, payment, verdict (AC-4) | coordinator | M1 | 4 |
| A9 | CB, ban, new tile, Pause/Resume/Cancel (AC-5, AC-6) | coordinator | M2 | 3 |
| A10 | Worker attacks; sandbox and `.blend` upload (AC-19…AC-21) | worker, coordinator | M2 | 5 |
| A11 | L1: `register-workers.ts`, anchors and their queue | infra, coordinator | M2 | 5 |
| A12 | Replay recording, `metrics.jsonl`, health, network, `output.zip/mp4` | coordinator | M1–M2 | 6 |
| A13 | Rebalancing; stand ready for judging: 30 frames, Replay, 5 tabs, clean clone | infra | M3 | 3 |

| Half | M0 | M1 | M2 | M3 | Total |
| --- | --- | --- | --- | --- | --- |
| naezo: root, protocol, web, addon, scenes, acceptance | 8 | 20 | 14 | 16 | **58** |
| unwinned: fnn, coordinator, worker, infra | 9 | 27 | 18 | 3 | **57** |

Following the previous project's pattern (naezo — frontend and shared parts, unwinned — backend and infra) the
split came out 47 versus 68. naezo took the pieces that touch the server only through the contract: demo scenes
(N5), live e2e (N6), `metrics.ts` and Replay export. The boundary: **naezo — everything people see, the contract
and independent acceptance** (e2e is not written by whoever builds the server); **unwinned — everything on the
server that moves money and pixels**: nodes, channels, workers, Blender, the coordinator with artist-agent, and L1.
The seams are the coordinator's HTTP and WS, blob, `network.json`, `replays/<run>/`; their types live in
`protocol`. The skew across milestones is intentional: unwinned's path is critical, and the light M3 is a reserve
for `fnn` and Pudge surprises; if it is not needed, unwinned takes bugs from e2e.

## 3. The `packages/protocol` contract

Owner — naezo. Changing the exports (API, WS and worker types, blob, `aad`, FAIL reasons, the `verifyFrame`
signature, Replay and metrics types) requires an ADR by naezo and an approve from unwinned in the PR; unwinned
requests a change through a task for naezo. Internals (SSIM, decoder) need no approve as long as the signatures
and test vectors stay the same. `packages/fnn` belongs to unwinned; its types mirror
`docs/architecture/contracts/fnn-rpc.md`.

## 4. Parallel start

In the first 3–4 hours of M0 naezo ships protocol v0: SPEC §6.1–6.3 types, JSON fixtures for every event and DTO,
`encodeAad`, `encryptFrame`/`decryptFrame`, `verifyFrame` with a real level 0 and a stub for levels 1–2.
Meanwhile unwinned does the probes and compose, which do not need the contract. Then:
- web mocks the coordinator with the Replay engine on a synthetic recording (events from the fixtures, real
  ciphertexts from `protocol`); it moves to the live stand once AC-8 is green (end of M1);
- acceptance writes e2e against the fixtures with `skip` and removes it once AC-7 is green;
- the coordinator works with the verifier stub until N3 is merged, with the test scene from the probe until N5 is
  merged, and in unit tests with a fake `fnn` on the probe fixtures;
- the add-on goes straight against the live stand (M3).

## 5. M0 (until 14.12 06:00 UTC)

**naezo:** N1, N2. Probes: identical AES-GCM and SHA-256 in Node 22 and Chromium; a pure-JS PNG decoder (ADR,
`deps.allow`); add-on panel registration in `blender -b` of the version unwinned pins; `routeWebSocket` in
Playwright (for AC-25). Results go into ADRs and `docs/architecture/contracts/protocol.md`.

**unwinned:**
- `fnn v0.10.1` (`nervosnetwork/fiber` release, verify the checksum), 2–3 nodes on Pudge. Call every RPC in
  SPEC §2.3: `node_info`, `connect_peer`, `list_peers`, `open_channel` (`accept_channel`, if needed),
  `list_channels`, `update_channel`, `new_invoice` with `payment_preimage` and `sha256`, `parse_invoice`,
  `send_payment` through a hop with a fee, `get_payment`. Requests and responses go into `fnn-rpc.md` and fixtures.
  Answer: are numbers hex? does the invoice contain the payee's key? is `payment_preimage` in `get_payment`? does
  the Hub take 50000 ppm? does a node accept a channel on its own? what is the minimum channel amount?
- Blender: pin version 4.x (official tarball); flags and order per SPEC §8.1; does the border tile match a crop of
  the full render (CPU, same seed, denoise off); frame time; autoexec blocking → `blender.md`.
- `@ckb-ccc/ccc`: a cell with data, Type ID, re-creation, `get_transaction`, fees and capacity → `l1.md`.
- Compose with 5 nodes and networks (channels in M1). Give the humans the node and coordinator addresses for
  funding, without keys.

Done M0: AC-0.1–AC-0.3, notes from the three probes in `docs/architecture/contracts/`, a message to the humans.

## 6. Milestones

| Milestone | Deadline (UTC) | Essence | Acceptance |
| --- | --- | --- | --- |
| M0 | 14.12 06:00 | monorepo, contract v0, probes, compose | AC-0.1–AC-0.3 |
| M1 | 15.12 12:00 | one job end to end on Pudge, frames are decrypted in Studio | AC-1…AC-4, AC-7, AC-8, AC-31, AC-32 |
| M2 | 16.12 18:00 | attacks and CB, pause, L1, upload, sandbox | AC-5, AC-6, AC-9…AC-15, AC-19…AC-22, AC-24, AC-25 |
| M3 | 17.12 20:00, freeze | Replay, `/guide`, add-on, metrics, rebalancing, UI layout | AC-16…AC-18, AC-23, AC-26…AC-30 |

After the freeze — bug fixes only; until 18.12 23:59 the humans do the video, README, business texts, CKBoost.
Hackathon mode: `gates = false`, milestones run back to back, the demo is a `to:human` message. If something is
needed from the humans or the neighbour machine, move the task to `blocked` with a message and carry on against the
contract mock.

## 7. Needed from the humans before the end of M0

1. A VPS for the stand (target 8 vCPU, 16 GB), a domain, ssh for unwinned; confirm it is not `longhaul-vps`.
2. Test CKB from the Pudge Faucet to addresses from unwinned, target ~5000 CKB (channels, stakes, Reputation Cell,
   fees); the probe will refine this.
3. Confirm the `CONFLICTS.md` decisions, OWNERS and the split, the 0.15 CKB price, the English UI, dropping USD.
4. A repository (private is OK) and access for the judges to the submission.
