# Module protocol

- Owner: naezo (see OWNERS)
- Paths: `packages/protocol/`
- Contracts: `docs/architecture/contracts/protocol.md`
- Related ADRs: ADR-0003, ADR-0005, ADR-0009, ADR-0015

## Purpose

The contract and shared code of all sides: HTTP/WS/worker types, constants, `aad`, blob, AES-GCM, SHA-256,
merkle, PNG decoder, SSIM and tile check (`verifyFrame`), metrics summary (`summarizeMetrics`), fixtures.
One code base in Node and the browser.

## Public API

`@framemesh/protocol` (`src/index.ts`) and `@framemesh/protocol/fixtures` (`src/fixtures.ts`) — signatures are in the
contract. Whatever `index.ts` does not re-export is internal.

Shared constants (ADR-0015): `WORKER_IDS`, `ROGUE_MODES`, `JOB_ID_RE`, `MAX_BLEND_BYTES`, `MAX_FRAME_SIDE`;
type `ReplayIndex` (file `/replay/index.json`). Modules take them from here and do not copy them.

## Depends on

Nothing: WebCrypto and `DecompressionStream` are global in Node 22 and the browser.

## Notes for the worker

- A new export or a signature change = ADR + approve from unwinned: create a `decision` and stop.
- Erasable TS only, relative imports with `.ts`; `node:*` in production code is forbidden (`npm run arch`).
- Tests: `packages/protocol/src/*.test.ts` and `test/vectors.test.ts` (AC-2 vectors on frames of three scenes:
  `test/vectors/`, generator `test/make-vectors.py`); `node:fs` is allowed in tests.
- Tests read as files (not by import, so INV-7 holds) `packages/fnn/fixtures/live/paid-pair.json`
  (AC-1, owner unwinned) and `apps/web/public/replay/synthetic/metrics.jsonl`: if they move, the test fails.
