# Invariants

Architecture rules and how each one is enforced. Line format: `- **INV-N** <rule>. check: <check>`, where the check is
`depcruise:<rule>` (rule name in `.dependency-cruiser.cjs`, run by `npm run arch`), `test:<path>` (a vitest
architecture test, run by `npm test`) or `review` (no automated check). CI runs both commands on every pull request.
A new invariant needs an ADR. Numbers INV-1, INV-2, INV-4 and INV-5 are not used.

- **INV-3** Every dependency in the `package.json` manifests is listed in `deps.allow` with a link to an existing ADR. check: review
- **INV-6** A workspace imports another only via `@framemesh/<package>`; apps do not import each other (ADR-0003). check: depcruise:no-cross-module
- **INV-7** The `packages/protocol` contract does not depend on other workspaces. check: depcruise:contracts-are-leaves
- **INV-8** No circular dependencies. check: depcruise:no-circular
- **INV-9** Production code does not import tests, `<workspace>/test/` directories or test doubles (`fixtures.ts`, `fake*.ts` at any depth of `src/` in any workspace; ADR-0009, ADR-0011, ADR-0013). check: depcruise:no-test-imports-in-src
- **INV-10** protocol production code uses no Node built-in modules: the same code runs in the browser and in Node (ADR-0005). check: depcruise:protocol-isomorphic
- **INV-11** Web does not import the fnn client: node RPC is not reachable from the browser. check: depcruise:web-no-fnn
- **INV-12** No import resolves outside the checked directory; otherwise INV-6…INV-11 are blind (ADR-0011). check: depcruise:not-outside-repo
- **INV-13** Workspace production code imports an external package only from its own `package.json` (ADR-0004, ADR-0013). check: depcruise:deps-in-own-manifest
- **INV-14** In web, `fetch` is called only in `api.ts`, `session.tsx`, `source/*.ts` and `guide/guide.ts`, and every call gets a deadline `signal` from `withTimeout` (ADR-0019). check: test:apps/web/src/requests.arch.test.ts
