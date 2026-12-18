// Architecture boundaries (ADR-0003). Rule names are the `check: depcruise:<name>` entries in INVARIANTS.md.
// A new rule = an ADR + a line in INVARIANTS.md.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-cross-module',
      comment: 'A workspace imports another only through its entry point (@framemesh/<package>); apps do not import each other',
      severity: 'error',
      from: { path: '^(apps|packages)/([^/]+)/' },
      to: {
        path: '^(apps|packages)/',
        pathNot: ['^$1/$2/', '^packages/(protocol|fnn)/src/(index|fixtures)\\.ts$'],
      },
    },
    {
      name: 'contracts-are-leaves',
      comment: 'packages/protocol is the contract: it depends on no other workspace',
      severity: 'error',
      from: { path: '^packages/protocol/' },
      to: { path: '^(apps|packages)/', pathNot: '^packages/protocol/' },
    },
    {
      name: 'protocol-isomorphic',
      comment: 'Protocol production code runs in both the browser and Node: no Node built-in modules',
      severity: 'error',
      from: { path: '^packages/protocol/src/', pathNot: '\\.test\\.ts$' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'web-no-fnn',
      comment: 'The browser does not call the fnn RPC (SPEC §3.3)',
      severity: 'error',
      from: { path: '^apps/web/' },
      to: { path: '^packages/fnn/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-test-imports-in-src',
      comment: 'Production code does not import tests or test doubles (fixtures, fake*): otherwise production would silently run against a fake network',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/src/', pathNot: ['\\.test\\.tsx?$', '/(fake[^/]*|fixtures)\\.ts$'] },
      // a test double is a fake*.ts or fixtures.ts file at any depth under src/ of any workspace (ADR-0013)
      to: { path: ['^(tests|e2e)/', '^(apps|packages)/[^/]+/test/', '\\.test\\.tsx?$', '^(apps|packages)/[^/]+/src/(fake[^/]*|fixtures)\\.ts$', '^(apps|packages)/[^/]+/src/.*/(fake[^/]*|fixtures)\\.ts$'] },
    },
    {
      name: 'deps-in-own-manifest',
      comment: 'An external package is imported only by the workspace whose package.json lists it: a package hoisted to the root node_modules is otherwise reachable by all (ADR-0004, ADR-0013)',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/(src|scripts)/', pathNot: '\\.test\\.tsx?$' },
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'not-outside-repo',
      comment: 'The import resolved outside the repo (a foreign node_modules next to the worktree): the other rules are blind on such edges (ADR-0011)',
      severity: 'error',
      from: {},
      to: { path: '^\\.\\./', pathNot: '/node_modules/' },
    },
    {
      name: 'not-to-unresolvable',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    // workspace packages export .ts sources via "exports" (ADR-0003)
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'require', 'node', 'default'] },
  },
};
