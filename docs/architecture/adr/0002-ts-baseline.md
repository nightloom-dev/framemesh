# ADR-0002: Базовый тулчейн профиля TS

- Статус: accepted
- Дата: 2026-12-13
- Машина/автор: шаблон Longhaul (профиль ts)

## Контекст

`scripts/verify` — единственный гейт Done: билд, линт, тесты, e2e и архитектура должны проверяться
машиной одинаково локально и в CI.

## Решение

- `typescript` (`tsc --noEmit`, strict) — билд; `eslint` + `@eslint/js` + `typescript-eslint` — линт.
- `dependency-cruiser` — границы модулей: `src/modules/<m>/` импортирует другие модули только через
  `src/contracts/`; без циклов; прод-код не импортирует тесты.
- `vitest` — unit/integration, `vitest list` даёт счётчик тестов для `verify:test-count`.
- `@playwright/test` — e2e по сценариям `ACCEPTANCE.md`, файлы `e2e/ac-<n>.spec.ts`.
- `@types/node` — типы рантайма.

## Последствия

- Все перечисленные пакеты — в `deps.allow` со ссылкой на этот ADR; любая новая зависимость — новый ADR.
- Структура кода: `src/contracts/`, `src/modules/<модуль>/`, `tests/`, `e2e/`.
- Структура кода заменена ADR-0003 (npm workspaces `apps/*`, `packages/*`); пакеты тулчейна — эти же.
