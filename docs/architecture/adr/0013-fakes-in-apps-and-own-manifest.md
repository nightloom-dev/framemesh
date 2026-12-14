# ADR-0013: Двойники в `apps/*` — тоже тестовый код; внешний пакет — только из своего манифеста

- Статус: accepted
- Дата: 2026-12-14
- Машина/автор: naezo (корень монорепо)
- Задачи: арх-аудит M2/M3 (отчёт в `docs/state/MILESTONES.md`)

## Контекст

Арх-аудит M2/M3 проверил правила dependency-cruiser запрещёнными импортами в копии репо. Два пробела:

1. INV-9 считал двойниками только `fake*.ts` и `fixtures.ts` в `packages/*/src/`. В M2 двойник появился в
   приложении (`apps/coordinator/src/l1/fake-l1.ts`): его импорт из `apps/coordinator/src/main.ts` проходил
   проверку, то есть прод мог молча работать с поддельным L1. Это второй пробел INV-9 (первый — каталоги
   `test/`, ADR-0011).
2. ADR-0004 разрешает `ws` и `@ckb-ccc/ccc` только coordinator и worker, но проверки не было: npm поднимает
   пакеты в корневой `node_modules`, и импорт `@ckb-ccc/ccc` из `apps/worker/src`, `ws` из
   `packages/protocol/src` и из `apps/web/src` проходил и `npm run arch`, и `scripts/verify`
   (`deps-allowlist` смотрит только в манифесты).

## Решение

1. INV-9 (`no-test-imports-in-src`): двойник — файл `fake*.ts` или `fixtures.ts` на любой глубине `src/`
   любого workspace (`apps/*` и `packages/*`). Двойники по-прежнему импортируют друг друга и тесты их.
2. Новое правило `deps-in-own-manifest` (INV-13): прод-код workspace (`src/`, `scripts/`, кроме `*.test.*`)
   импортирует внешний пакет, только если тот записан в `package.json` этого workspace (типы зависимостей
   `npm-no-pkg`, `npm-unknown` запрещены).

## Отклонено

- Вынести двойники из `src/` в `test/` — правка модулей соседа и путей экспорта `@framemesh/*/fixtures`
  (ADR-0009) за три дня до код-фриза; правило по имени файла закрывает пробел без переноса.
- Отключить поднятие пакетов (`install-strategy=nested`) — меняет установку для всех, дольше `npm ci`.

## Последствия

Новый двойник называется `fake*.ts` или `fixtures.ts` — иначе правило его не видит. Workspace, которому нужен
внешний пакет, записывает его в свой `package.json` (и в `deps.allow` через ADR). Проверено в копии: на main
оба правила зелёные; красные — импорт `fake-l1.ts` из `main.ts`, `@ckb-ccc/ccc` из `apps/worker/src`, `ws` из
`packages/protocol/src` и `apps/web/src`.
