# ADR-0002: Base toolchain of the TS profile

- Status: accepted
- Date: 2026-12-13
- Machine/author: Longhaul template (ts profile)

## Context

`scripts/verify` is the only Done gate: build, lint, tests, e2e and architecture must be checked
by machine, the same way locally and in CI.

## Decision

- `typescript` (`tsc --noEmit`, strict) for the build; `eslint` + `@eslint/js` + `typescript-eslint` for lint.
- `dependency-cruiser` for module boundaries: `src/modules/<m>/` imports other modules only through
  `src/contracts/`; no cycles; production code does not import tests.
- `vitest` for unit/integration; `vitest list` gives the test count for `verify:test-count`.
- `@playwright/test` for e2e from the `ACCEPTANCE.md` scenarios, files `e2e/ac-<n>.spec.ts`.
- `@types/node` for runtime types.

## Consequences

- All listed packages are in `deps.allow` with a link to this ADR; any new dependency needs a new ADR.
- Code layout: `src/contracts/`, `src/modules/<module>/`, `tests/`, `e2e/`.
- The code layout is superseded by ADR-0003 (npm workspaces `apps/*`, `packages/*`); the toolchain packages stay the same.
