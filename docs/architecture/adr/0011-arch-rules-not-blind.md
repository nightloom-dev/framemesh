# ADR-0011: The boundary check does not go blind outside the root and sees `test/` directories

- Status: accepted
- Date: 2026-12-14
- Machine/author: naezo (monorepo root)
- Tasks: framemesh-920.63 (M1 arch audit)

## Context

The M1 arch audit tested the dependency-cruiser rules with forbidden imports in a copy of the repo. It found two gaps:

1. In a worktree without its own `node_modules`, `@framemesh/*` packages resolve to the neighbouring checkout, the edge path
   starts with `../`, and rules with `^(apps|packages)/` paths stay silent on it: only three of eight forbidden imports
   went red. CI is unaffected (`npm ci` at the root), but a local `npm run arch` is falsely green.
2. INV-9 did not count `<workspace>/test/` directories as test code: importing `apps/coordinator/test/stand-in.ts`
   from `src/` passed.

## Decision

1. New rule `not-outside-repo` (INV-12): no graph edge leads outside the directory the check was
   run from (`^\.\./`, except `node_modules`). A blind layout turns red instead of green.
2. INV-9 (`no-test-imports-in-src`) extended with the path `^(apps|packages)/<workspace>/test/`.

## Rejected

- Fixing path resolution (tsconfig `paths`, aliases): a second resolution mechanism next to package `exports`
  (ADR-0003); divergence between the two is exactly the source of such gaps.
- A test invariant "outgoing coordinator messages pass the contract guard" (an audit proposal) is out of scope here:
  it is the neighbour machine's module and a new protocol export; decided separately if contract mismatches recur.

## Consequences

A worktree that runs `npm run arch` or `scripts/verify` installs its own dependencies (`npm ci`); a symlink to
the main checkout's `node_modules` now makes `arch` red. Verified in a copy: on main both rules are green;
the `src → test/` import and resolving `@framemesh/protocol` outward are red.
