# ADR-0015: protocol v0.2 contract — shared constants instead of copies in modules

- Status: accepted (approve unwinned 2026-12-14 17:53Z, thread framemesh-wisp-3l7)
- Date: 2026-12-14
- Machine/author: naezo (owner of `packages/protocol`)
- Tasks: framemesh-ykp.17 (M2/M3 architecture audit)

## Context

The M2/M3 architecture audit found contract literals duplicated across modules (AGENTS.md, rule 8): the worker
list `['w1','w2','w3']` (coordinator in five files, worker, fnn, web, scripts), the `job_id` pattern
(coordinator, worker in two files, `scripts/export-replay.ts`), the `.blend` size limit (web and coordinator),
the frame side limit 8192 (private `MAX_SIDE` in `png.ts` and two copies in coordinator), and the rogue modes
(coordinator and worker). The type of `/replay/index.json` (ADR-0009 item 7) is defined only in web, while
`scripts/export-replay.ts` writes the file untyped. The values currently match (checked by the audit), but if one
copy diverges the two sides silently disagree: e.g. web accepts a file that coordinator rejects.

## Decision

Add to `@framemesh/protocol` (additions only; the wire format and existing exports do not change):

| Export | Value |
| --- | --- |
| `WORKER_IDS: readonly WorkerId[]` | `['w1', 'w2', 'w3']` |
| `ROGUE_MODES: readonly RogueMode[]` | `['wrong_key', 'garbage', 'upscale']` |
| `JOB_ID_RE: RegExp` | `/^[A-Za-z0-9_-]{1,64}$/` — job id and Replay recording name |
| `MAX_BLEND_BYTES` | `25 * 1024 * 1024` |
| `MAX_FRAME_SIDE` | `8192` — frame side limit in `decodePng` |
| `type ReplayIndex` | `{ default: string; outputs?: Record<string, ('mp4' \| 'zip')[]> }` |

Module copies are replaced by imports: web and `scripts/` right away (naezo); coordinator, worker and fnn via a
task for their owner (non-blocking: the values match).

## Rejected

- `isCoordinatorMessage` (suggested by the audit): no consumer.
- A machine rule "a contract literal is not repeated": a regex over code lines gives false positives in tests and
  fixtures; a single shared source is enough.

## Consequences

A new contract constant goes into `packages/protocol/src/constants.ts`, not next to its first consumer. The
summary in `contracts/protocol.md` gained a "Constants" section.
