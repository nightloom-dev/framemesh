# ADR-0003: Monorepo on npm workspaces, packages are TS sources

- Status: accepted
- Date: 2026-12-13
- Machine/author: naezo (root module)
- Task: M0, PHASE0 N1

## Context

SPEC §3.1–3.2: npm workspaces, `apps/{web,coordinator,worker}`, `packages/{protocol,fnn}`, Node 22 + TS,
the same `protocol` code in the browser and Node. Template ADR-0002 assumed `src/contracts/` and `src/modules/`;
a monorepo has neither. Needed: a build without extra steps, uniform script launching, machine-checked module boundaries.

## Options

1. Packages build to `dist/` (tsc/tsup), consumers take JS. An extra build step and watch in dev.
2. Packages export `.ts` sources via `exports`; Node 22.18+ strips types itself, as do Vite and vitest.
3. Project references (`tsc -b`). Require `composite` and declaration emit.

## Decision

Option 2.
- Root: `workspaces: ["packages/*", "apps/*"]`, `engines.node >= 22.18`, CI on Node 22.
- Package: `package.json` with `"type": "module"`, `"exports": {".": "./src/index.ts"}`; name `@framemesh/<package>`.
  Own `tsconfig.json` with `extends: "../../tsconfig.base.json"` and a `build` script (at least `tsc --noEmit`;
  web also `vite build`). The root `npm run build` runs `build` in every workspace, then the root `tsc`
  (`e2e/`, `scripts/`, configs).
- `tsconfig.base.json`: NodeNext, strict, `erasableSyntaxOnly`, `verbatimModuleSyntax`,
  `allowImportingTsExtensions`. Relative imports carry the `.ts` extension; no enum/namespace/parameter
  properties: code runs as `node file.ts` without transpilation. Web may override to `Bundler`.
- Scripts `scripts/*.ts` run as `node scripts/<x>.ts`; an `npm run` entry for each SPEC §3.2 script lives in the root.
- Tests: vitest from the root, `{packages,apps}/*/{src,test}/**/*.test.{ts,tsx}` and `scripts/**/*.test.ts`.
- Boundaries via dependency-cruiser (`npm run arch`):
  `no-cross-module`: a workspace imports another only through `@framemesh/<package>` (entry point or
  `fixtures`), apps do not import each other; `contracts-are-leaves`: protocol depends on no other
  workspace; `protocol-isomorphic`: protocol production code uses no Node built-in modules; `web-no-fnn`:
  the browser does not import the fnn client (SPEC §3.3); plus `no-circular`, `no-test-imports-in-src`.

## Consequences

- ADR-0002: toolchain packages unchanged; the `src/contracts`/`src/modules` layout is replaced by this one.
- Invariants: INV-6…INV-9 rewritten to the rules above; INV-10 (`protocol-isomorphic`) and
  INV-11 (`web-no-fnn`) added.
- Dependencies: `@framemesh/protocol`, `@framemesh/fnn` (workspace) in `deps.allow`. TS runners (`tsx`,
  `ts-node`) are not needed.
- All modules affected: unwinned creates `packages/fnn`, `apps/coordinator`, `apps/worker` on this pattern.
