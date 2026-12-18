# ADR-0005: protocol v0 contract

- Status: accepted
- Date: 2026-12-13

## Context

`packages/protocol` is the only seam between web, coordinator, worker, add-on and acceptance.
Needed: wire types, shared crypto and a verifier that behave the same in Node 22 and Chromium (AC-3), and
fixtures used by the web mocks and coordinator tests. Additions to this contract are in ADR-0009 and ADR-0015.

## Options

1. Crypto on `node:crypto` + a separate browser implementation. Two codebases risk diverging verdicts.
2. Only WebCrypto (`globalThis.crypto.subtle`) and `DecompressionStream`: available in both Node 22 and the browser.
3. A PNG decoder from npm (`fast-png`, `upng-js`, `pngjs`): a dependency with `pako`/`zlib` for ~100 lines.

## Decision

- Option 2: one codebase with no Node built-in modules (`depcruise:protocol-isomorphic`). AES-256-GCM, 12-byte
  nonce, 16-byte tag at the end of the ciphertext (as in WebCrypto), SHA-256 via `crypto.subtle`.
- Own PNG decoder on `DecompressionStream('deflate')`: no interlace, colour type 0/2/4/6, depth 8/16 (what
  Blender writes); anything else is a decoding error. `decodePng`/`encodePng` are exported:
  the coordinator picks a tile from the reference render, web and tests build synthetic frames. No dependencies.
- Types in `src/types.ts`, constants in `src/constants.ts`; this is the contract. Summary, function signatures and
  formats: `docs/architecture/contracts/protocol.md`.
- Fixtures: TS module `@framemesh/protocol/fixtures`: an object for each HTTP DTO, job event and worker
  message with `satisfies <Type>` (a JSON import widens literals to `string` and skips the `satisfies` check).
  The synthetic Replay recording for web is built from them.
- Formats: hex `0x` lowercase; shannons are integers; `aad` =
  UTF-8 `<job_id>:<k>:<worker_node_id>`; invoice `description` = `<job_id>:<k>`; `job_id` is
  `[A-Za-z0-9_-]{1,64}`; WS events carry `ts` (ms) and a `type` field; worker token in HTTP is
  `Authorization: Bearer <token>`.
- Probe `e2e/platform-probes.spec.ts` (Playwright 1.66, Chromium 160, Node 22/24): AES-GCM and SHA-256 match
  byte for byte, `DecompressionStream('deflate')` reads a zlib stream, `routeWebSocket` substitutes WS (for AC-25).
- Failed decryption returns `null`, not an exception. `verifyFrame`: anything the worker sent yields a verdict; a bad
  reference render (a coordinator bug) throws, no CB. A frame is capped by `MAX_FRAME_PIXELS` before decompression.

## Consequences

- Invariants: INV-10 `protocol-isomorphic` (ADR-0003).
- Dependencies: none.
- Affects web, coordinator, worker, acceptance. Changing exports requires a new ADR; internals (SSIM, decoder)
  need none if signatures and test vectors stay the same.
