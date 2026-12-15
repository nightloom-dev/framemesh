# Инварианты

Правило без машинной проверки сюда не попадает. Формат строки:
`- **INV-N** <правило>. check: <проверка>`, где проверка —
`verify:<имя>` (встроена в scripts/verify), `depcruise:<правило>` (имя правила в .dependency-cruiser.cjs),
`test:<путь>` (файл арх-теста), `deny:<файл>` (cargo-deny). `verify` краснеет на правиле без проверки.

- **INV-1** Ветка воркера не меняет пути модулей чужой машины (OWNERS). check: verify:owners
- **INV-2** Ветка воркера не меняет SPEC, ACCEPTANCE, e2e, verify, ADR, deps.allow, контракты, CI. check: verify:protected-paths
- **INV-3** Каждая зависимость в манифестах есть в deps.allow со ссылкой на существующий ADR. check: verify:deps-allowlist
- **INV-4** AGENTS.md ≤150 строк, доки в лимитах символов `[limits]`. check: verify:size-limits
- **INV-5** Число тестов не падает относительно main. check: verify:test-count
- **INV-6** Workspace импортирует другой только через `@framemesh/<пакет>`, apps друг друга не импортируют (ADR-0003). check: depcruise:no-cross-module
- **INV-7** Контракт `packages/protocol` не зависит от других workspace. check: depcruise:contracts-are-leaves
- **INV-8** Нет циклических зависимостей. check: depcruise:no-circular
- **INV-9** Прод-код не импортирует тесты, каталоги `<workspace>/test/` и тестовые двойники (`fixtures.ts`, `fake*.ts` на любой глубине `src/` любого workspace; ADR-0009, ADR-0011, ADR-0013). check: depcruise:no-test-imports-in-src
- **INV-10** Прод-код protocol без встроенных модулей Node: один код в браузере и Node (ADR-0005). check: depcruise:protocol-isomorphic
- **INV-11** Web не импортирует клиент fnn: RPC нод браузеру недоступен (SPEC §3.3). check: depcruise:web-no-fnn
- **INV-12** Ни один импорт не разрешается за пределы каталога проверки: иначе INV-6…INV-11 слепы (ADR-0011). check: depcruise:not-outside-repo
- **INV-13** Прод-код workspace импортирует внешний пакет только из своего `package.json` (ADR-0004, ADR-0013). check: depcruise:deps-in-own-manifest
- **INV-14** В web `fetch` вызывается только в `api.ts`, `session.tsx`, `source/*.ts` и `guide/guide.ts`, и каждый вызов получает `signal` срока от `withTimeout` (ADR-0019). check: test:apps/web/src/requests.arch.test.ts
