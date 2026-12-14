// Архитектурные границы (ADR-0003). Имена правил — это check: depcruise:<имя> в INVARIANTS.md.
// Новое правило = ADR + строка в INVARIANTS.md.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-cross-module',
      comment: 'Workspace импортирует другой только через его точку входа (@framemesh/<пакет>), apps друг друга не импортируют',
      severity: 'error',
      from: { path: '^(apps|packages)/([^/]+)/' },
      to: {
        path: '^(apps|packages)/',
        pathNot: ['^$1/$2/', '^packages/(protocol|fnn)/src/(index|fixtures)\\.ts$'],
      },
    },
    {
      name: 'contracts-are-leaves',
      comment: 'packages/protocol — контракт: не зависит от других workspace',
      severity: 'error',
      from: { path: '^packages/protocol/' },
      to: { path: '^(apps|packages)/', pathNot: '^packages/protocol/' },
    },
    {
      name: 'protocol-isomorphic',
      comment: 'Прод-код protocol работает и в браузере, и в Node: без встроенных модулей Node',
      severity: 'error',
      from: { path: '^packages/protocol/src/', pathNot: '\\.test\\.ts$' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'web-no-fnn',
      comment: 'Браузер не ходит в RPC fnn (SPEC §3.3)',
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
      comment: 'Прод-код не импортирует тесты и тестовые двойники (fixtures, fake*): иначе прод молча работал бы с поддельной сетью',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/src/', pathNot: '(\\.test\\.tsx?$|/src/(fake[^/]*|fixtures)\\.ts$)' },
      to: { path: '(^(tests|e2e)/|^(apps|packages)/[^/]+/test/|\\.test\\.tsx?$|^packages/[^/]+/src/(fake[^/]*|fixtures)\\.ts$)' },
    },
    {
      name: 'not-outside-repo',
      comment: 'Импорт разрешился за пределы каталога (чужой node_modules у worktree): остальные правила на таких рёбрах слепы (ADR-0011)',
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
    // workspace-пакеты экспортируют .ts-исходники через "exports" (ADR-0003)
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'require', 'node', 'default'] },
  },
};
