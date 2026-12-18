# INDEX: SPEC map

> A task card points to a section with the line `read: docs/spec/SPEC.md#4.3` (subsection) or `#4.` (whole
> section, with a dot). Modules follow `OWNERS` (PHASE0 §1): naezo — `root`, `protocol`, `web`, `addon`, `scenes`,
> `acceptance`; unwinned — `fnn`, `coordinator`, `worker`, `infra`. "all" — read by every module.
> Source discrepancies — `CONFLICTS.md#R-<n>`, scenarios — `ACCEPTANCE.md#AC-<n>`.

## Sections

| § | Topic | Modules |
| --- | --- | --- |
| 1.1 | product, audience, why Fiber | all (web — UI texts) |
| 1.2 | deadlines, hackathon rules for code | all |
| 1.3 | P0 scope, out of scope | all |
| 1.4 | terms | all |
| 2.1 | channels, liquidity, multihop | fnn, coordinator, infra |
| 2.2 | `fnn` version, network, RPC client | fnn, infra, coordinator, worker |
| 2.3 | RPCs used, `sha256`, `max_fee_amount` | fnn, coordinator, worker, infra |
| 2.4 | CKB cells, Type ID, `@ckb-ccc/ccc` | coordinator, infra |
| 3.1 | stack | all |
| 3.2 | repo layout, component roles | all; root |
| 3.3 | topology, channels, `network.json`, compose networks | infra, coordinator, worker, web (Topology Bar) |
| 4.1 | preparing reference renders and the tile | coordinator, protocol |
| 4.2 | dispatch, scene delivery, rendering | coordinator, worker |
| 4.3 | encryption, `new_invoice` | worker, protocol |
| 4.4 | payment: invoice checks, `send_payment`, `get_payment` | coordinator |
| 4.5 | verification, authoritative verdict, in-browser verification | protocol, coordinator, web |
| 4.6 | protocol invariants | all; acceptance |
| 4.7 | blob formats, `aad`, hex, amounts | protocol, worker, coordinator, web |
| 5.1 | verification levels and thresholds | protocol, coordinator, web |
| 5.2 | tile determinism, calibration | protocol, worker, coordinator, scenes |
| 5.3 | Circuit Breaker | coordinator, web |
| 5.4 | `garbage`/`upscale`/`wrong_key` attacks | worker, coordinator, web, acceptance |
| 6.1 | HTTP API | coordinator, protocol, web, addon, acceptance |
| 6.2 | `/ws/jobs/:id` events | protocol, coordinator, web, acceptance |
| 6.3 | `/ws/worker` protocol | protocol, coordinator, worker |
| 6.4 | lock, queue, Pause/Resume/Cancel, rate limit | coordinator, web, acceptance |
| 7.1 | Worker Stake Cell | infra (`register-workers.ts`), coordinator, acceptance |
| 7.2 | Reputation Cell, anchor, `merkle_root` | coordinator, web, acceptance |
| 7.3 | L1 limitations in the MVP | coordinator, web (§11) |
| 8.1 | Blender command | worker, coordinator |
| 8.2 | sandbox | worker, coordinator, infra |
| 8.3 | `.blend` upload | coordinator, web |
| 8.4 | demo scenes | scenes, worker |
| 8.5 | Blender Add-on | addon, coordinator |
| 9.1 | Studio main screen | web |
| 9.2 | `/guide` | web |
| 9.3 | visual requirements | web, acceptance |
| 9.4 | Replay | web, coordinator (recording), acceptance (`export-replay.ts`) |
| 10.1 | deploy, healthcheck | infra, coordinator |
| 10.2 | rebalance | coordinator, infra (`rebalance.ts`) |
| 10.3 | metrics | coordinator (JSONL), acceptance (`metrics.ts`), web |
| 10.4 | `.env.example` | all |
| 10.5 | security (links) | infra, coordinator, worker |
| 11. | real vs simulated | web, all texts |
| 12. | test levels | acceptance, all |
| 13. | risks | all |

## By module

| Module | Paths | Read first |
| --- | --- | --- |
| root | monorepo root, CI | 3.1, 3.2, 1.2, 10.4 |
| protocol | `packages/protocol/` | 4.3–4.7, 5.1, 5.2, 6.1–6.3 |
| web | `apps/web/` | 9.1–9.4, 4.5, 5.3, 5.4, 6.1, 6.2, 11. |
| addon | `addon/` | 8.5, 6.1 |
| scenes | `scenes/` | 8.4, 5.2, 8.1 |
| acceptance | `scripts/verify-e2e.ts`, `metrics.ts`, `export-replay.ts` | ACCEPTANCE, 4.6, 6.1, 6.2, 10.3, 9.4 |
| fnn | `packages/fnn/` | 2.1–2.3 |
| coordinator | `apps/coordinator/` | 4.1–4.6, 5.3, 6.1–6.4, 7., 10.2, 10.3 |
| worker | `apps/worker/` | 4.2, 4.3, 5.4, 6.3, 8.1, 8.2 |
| infra | `infra/`, `setup-channels.ts`, `register-workers.ts`, `rebalance.ts` | 3.3, 2.2, 2.3, 7.1, 8.2, 10.1, 10.2 |

The sources are rarely needed directly: everything code needs is in SPEC. The exception is the Fiber reference and
doc links (`sources/HACKATHON.md`, section "Fiber technical foundation").
