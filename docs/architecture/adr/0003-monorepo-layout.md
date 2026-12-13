# ADR-0003: Монорепо на npm workspaces, пакеты — TS-исходники

- Статус: accepted
- Дата: 2026-12-13
- Машина/автор: naezo (модуль root)
- Задача: M0, PHASE0 N1

## Контекст

SPEC §3.1–3.2: npm workspaces, `apps/{web,coordinator,worker}`, `packages/{protocol,fnn}`, Node 22 + TS,
один код `protocol` в браузере и Node. Шаблон ADR-0002 предполагал `src/contracts/` и `src/modules/` —
в монорепо их нет. Нужны: сборка без лишних шагов, одинаковый запуск скриптов, машинные границы модулей.

## Варианты

1. Пакеты собираются в `dist/` (tsc/tsup), потребители берут JS. Лишний шаг сборки и watch в dev.
2. Пакеты экспортируют `.ts`-исходники через `exports`; Node 22.18+ снимает типы сам, Vite и vitest — тоже.
3. Project references (`tsc -b`). Требуют `composite` и эмита деклараций.

## Решение

Вариант 2.
- Корень: `workspaces: ["packages/*", "apps/*"]`, `engines.node >= 22.18`, CI на Node 22.
- Пакет: `package.json` с `"type": "module"`, `"exports": {".": "./src/index.ts"}`; имя `@framemesh/<пакет>`.
  Свой `tsconfig.json` с `extends: "../../tsconfig.base.json"` и скрипт `build` (минимум `tsc --noEmit`;
  web — ещё `vite build`). Корневой `npm run build` гоняет `build` всех workspace, затем `tsc` корня
  (`e2e/`, `scripts/`, конфиги).
- `tsconfig.base.json`: NodeNext, strict, `erasableSyntaxOnly`, `verbatimModuleSyntax`,
  `allowImportingTsExtensions`. Относительные импорты — с расширением `.ts`; без enum/namespace/parameter
  properties: код запускается `node file.ts` без транспиляции. Web может переопределить на `Bundler`.
- Скрипты `scripts/*.ts` запускаются `node scripts/<x>.ts`; `npm run` на каждый скрипт SPEC §3.2 — в корне.
- Тесты: vitest из корня, `{packages,apps}/*/{src,test}/**/*.test.{ts,tsx}` и `scripts/**/*.test.ts`.
- Границы — dependency-cruiser (`npm run arch`):
  `no-cross-module` — workspace импортирует другой только через `@framemesh/<пакет>` (точка входа или
  `fixtures`), apps друг друга не импортируют; `contracts-are-leaves` — protocol не зависит от других
  workspace; `protocol-isomorphic` — прод-код protocol без встроенных модулей Node; `web-no-fnn` —
  браузер не импортирует клиент fnn (SPEC §3.3); плюс `no-circular`, `no-test-imports-in-src`.

## Последствия

- ADR-0002: пакеты тулчейна те же, структура `src/contracts`/`src/modules` заменена этой.
- Инварианты: INV-6…INV-9 переписаны на правила выше, добавлены INV-10 (`protocol-isomorphic`) и
  INV-11 (`web-no-fnn`).
- Зависимости: `@framemesh/protocol`, `@framemesh/fnn` (workspace) — в `deps.allow`. Раннеры TS (`tsx`,
  `ts-node`) не нужны.
- Затронуты все модули: unwinned заводит `packages/fnn`, `apps/coordinator`, `apps/worker` по этому образцу.
