# ADR-0004: Зависимости половины unwinned — `ws` и `@ckb-ccc/ccc`

- Статус: accepted
- Дата: 2026-12-13
- Машина/автор: unwinned (модули coordinator, worker, infra)
- Задача: framemesh-920.19 (HTTP и WebSocket coordinator), framemesh-hez.10 (L1), framemesh-f9q.9 (проба ccc)

## Контекст

SPEC §6.2 и §6.3: coordinator держит два WebSocket-сервера — `/ws/jobs/:id` (события джоба для Studio) и
`/ws/worker` (протокол воркеров). В Node 22 есть встроенный клиент WebSocket, сервера нет. SPEC §2.4 и BRIEF
называют библиотеку для L1 — `@ckb-ccc/ccc` (Stake Cell, Reputation Cell, anchor). Правило §1.2: простой код без
лишних зависимостей.

## Варианты

1. Свой сервер WebSocket на `node:http`: рукопожатие и разбор кадров RFC 6455 руками.
2. `ws` — одна библиотека без обязательных транзитивных зависимостей.
3. SSE вместо WebSocket — ломает контракт web (ADR-0007: live через `/ws/jobs/:id`), а воркерам нужен
   двусторонний канал.

Для L1 альтернатива `@ckb-ccc/ccc` — собирать и подписывать транзакции CKB руками поверх JSON-RPC; ТЗ прямо
называет ccc.

## Решение

- `ws` (и dev-зависимость `@types/ws`) — только в `apps/coordinator`. Разбор кадров от недоверенных клиентов —
  граница доверия, свой парсер не пишем. Клиент воркера остаётся на встроенном `WebSocket` Node, без зависимости.
- `@ckb-ccc/ccc` — только в `apps/coordinator` (L1) и в скриптах половины unwinned (`scripts/setup-channels.ts`,
  `scripts/register-workers.ts`, `scripts/rebalance.ts`), если им нужна L1-транзакция. В `packages/protocol`,
  `packages/fnn`, `apps/worker` и `apps/web` эти пакеты не попадают.

## Последствия

- Инварианты: новых нет.
- Зависимости (`deps.allow`): `ws`, `@types/ws`, `@ckb-ccc/ccc` → ADR-0004.
- Затронутые модули и контракты: `apps/coordinator`; контракт `@framemesh/protocol` не меняется.
- Сервер WebSocket обязан ограничивать размер сообщения (`maxPayload`) и проверять токен воркера на upgrade —
  в задаче framemesh-920.19.
- Скачивание пакетов на машину unwinned разрешил человек 13.12; версии фиксирует `package-lock.json` в задачах,
  которые добавляют пакеты в манифест.
