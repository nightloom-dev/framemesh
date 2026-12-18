# ADR-0004: Coordinator dependencies: `ws` and `@ckb-ccc/ccc`

- Status: accepted
- Date: 2026-12-13

## Context

The coordinator runs two WebSocket servers: `/ws/jobs/:id` (job events for Studio) and `/ws/worker` (worker
protocol). Node 22 has a built-in WebSocket client but no server. L1 work (Stake Cell, Reputation Cell, anchor) needs
a CKB library. The project prefers simple code without needless dependencies.

## Options

1. Own WebSocket server on `node:http`: RFC 6455 handshake and frame parsing by hand.
2. `ws`: a single library with no mandatory transitive dependencies.
3. SSE instead of WebSocket: breaks the web contract (ADR-0007: live via `/ws/jobs/:id`), and workers need
   a bidirectional channel.

For L1 the alternative to `@ckb-ccc/ccc` (the CKB TypeScript SDK) is building and signing CKB transactions by hand
over JSON-RPC.

## Decision

- `ws` (and dev dependency `@types/ws`) only in `apps/coordinator`. Parsing frames from untrusted clients is
  a trust boundary; we do not write our own parser. The worker client stays on Node's built-in `WebSocket`, no dependency.
- `@ckb-ccc/ccc` only in `apps/coordinator` (L1) and in the channel and L1 scripts (`scripts/setup-channels.ts`,
  `scripts/register-workers.ts`, `scripts/rebalance.ts`) if they need an L1 transaction. These packages do not
  enter `packages/protocol`, `packages/fnn`, `apps/worker` or `apps/web`.

## Consequences

- Invariants: none new.
- Dependencies (`deps.allow`): `ws`, `@types/ws`, `@ckb-ccc/ccc` → ADR-0004.
- Affected modules and contracts: `apps/coordinator`; the `@framemesh/protocol` contract does not change.
- The WebSocket server must limit message size (`maxPayload`) and check the worker token on upgrade.
- Versions are pinned by `package-lock.json`.
