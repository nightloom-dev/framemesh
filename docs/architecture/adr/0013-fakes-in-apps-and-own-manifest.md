# ADR-0013: Fakes in `apps/*` are test code too; an external package only from the workspace's own manifest

- Status: accepted
- Date: 2026-12-14
- Machine/author: naezo (monorepo root)
- Tasks: M2/M3 architecture audit (report in `docs/state/MILESTONES.md`)

## Context

The M2/M3 architecture audit tested the dependency-cruiser rules with forbidden imports in a copy of the repo. Two gaps:

1. INV-9 treated only `fake*.ts` and `fixtures.ts` in `packages/*/src/` as fakes. In M2 a fake appeared in an
   app (`apps/coordinator/src/l1/fake-l1.ts`): importing it from `apps/coordinator/src/main.ts` passed the
   check, so production could silently run against a fake L1. This is the second INV-9 gap (the first was
   `test/` directories, ADR-0011).
2. ADR-0004 allows `ws` and `@ckb-ccc/ccc` only in coordinator and worker, but nothing checked it: npm hoists
   packages into the root `node_modules`, and importing `@ckb-ccc/ccc` from `apps/worker/src`, or `ws` from
   `packages/protocol/src` and `apps/web/src`, passed both `npm run arch` and `scripts/verify`
   (`deps-allowlist` looks only at manifests).

## Decision

1. INV-9 (`no-test-imports-in-src`): a fake is a `fake*.ts` or `fixtures.ts` file at any depth of `src/`
   in any workspace (`apps/*` and `packages/*`). Fakes may still import each other, and tests may import them.
2. New rule `deps-in-own-manifest` (INV-13): workspace production code (`src/`, `scripts/`, excluding `*.test.*`)
   imports an external package only if it is listed in that workspace's `package.json` (dependency types
   `npm-no-pkg` and `npm-unknown` are forbidden).

## Rejected

- Move fakes from `src/` to `test/`: means editing the neighbour machine's modules and the `@framemesh/*/fixtures`
  export paths (ADR-0009) three days before code freeze; a file-name rule closes the gap without moving files.
- Disable hoisting (`install-strategy=nested`): changes installation for everyone and slows `npm ci`.

## Consequences

A new fake is named `fake*.ts` or `fixtures.ts`, otherwise the rule does not see it. A workspace that needs an
external package lists it in its own `package.json` (and in `deps.allow` via an ADR). Verified in a copy: on main
both rules are green; red are importing `fake-l1.ts` from `main.ts`, `@ckb-ccc/ccc` from `apps/worker/src`, and `ws` from
`packages/protocol/src` and `apps/web/src`.
