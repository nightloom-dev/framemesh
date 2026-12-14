# Модуль fnn

- Владелец: unwinned (см. OWNERS)
- Пути: packages/fnn/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0003

## Назначение

Тонкий JSON-RPC клиент `fnn` v0.10.1 на `fetch` (SPEC §2.2) и `FakeFnn` — нода в памяти для unit-тестов. Без зависимостей, окружение не читает.

## Публичный API

- `createFnn(url, { timeout_ms?, signal?, fetch? })` → `Fnn`: по функции на метод. Поля snake_case, суммы — целые shannon, id — `Hex` (pubkey нода печатает без `0x`, нормализуем). `createRpc` — сырой вызов. Числа на проводе: `0x`, без ведущих нулей, ноль — `0x0`.
- Ошибки (по `instanceof`): `FnnRpcError` (code, data), `FnnHttpError`, `FnnBadBodyError`, `FnnTimeoutError`, `FnnNetworkError`, `FnnShapeError` (его подкласс `FnnDuplicateAttrError`: повтор вида атрибута инвойса, которого билдер ноды не допускает, все десять), `FnnRangeError`. Повторов нет; тексты ошибок без параметров запроса (ключ кадра).
- `send_payment({ invoice, max_fee_amount, max_fee_rate?, timeout_seconds? })`. Лимит комиссии = min(`max_fee_amount`, ceil(сумма × `max_fee_rate` / 1000)), ставка по умолчанию 5; хоп с 5 % требует `max_fee_rate >= 50` И `max_fee_amount >= ceil(сумма × 0,05)` (исходники, вживую не проверено).
- `Invoice` несёт `created_at_ms` (`data.timestamp`, обязателен), `signed` (есть `signature`; `parse_invoice` берёт и неподписанные) и `has_udt_script`.
- `paidPreimage(payment)` — ключ кадра из `Success`; нет поля — ошибка (SPEC §4.4). `isChannelReady(channel)`.
- `peerIdOf(node_id)`: PeerId = base58(0x12 0x20 ‖ SHA-256(сжатый pubkey)), совпал с 12 из 12 живых пар `list_peers`. `setupChannels`, `parseSetupEnv` — логика `scripts/setup-channels.ts` (см. infra.md).
- `@framemesh/fnn/fixtures` (только тесты): `FakeFnn`, `checkFixture`, `loadFixture` (`node:fs`).

## FakeFnn (по исходникам v0.10.1)

`new FakeFnn({ autoSettle?, now?, failOpens? })`; `addNode(name, { fee_ppm, currency, addresses })` → `Fnn`; `addChannel(a, b, { a, b })`; `settle`, `fail`, `markReady`, `balance`, `totalBalance`, `nodeId`. Как живая нода: `addresses` пуст; `connect_peer` по `/ip4/…/tcp/…/p2p/<PeerId>`; `open_channel` (от 100 CKB, пир подключён) сразу отдаёт временный id, канал `NegotiatingFunding` до `markReady(id)`; `list_channels` с `only_pending`/`include_closed` как в `live/`; `failOpens` оставляет `Closed`. `accept_channel` бросает ошибку (нода принимает сама). Только `sha256`, один хоп.

- `send_payment` резервирует сумму и комиссию; `settle` двигает балансы, `fail` снимает резерв. Комиссия хопа = ceil(сумма × ppm / 10⁶).
- Нет маршрута, нехватка баланса, комиссия выше лимита, протухший инвойс, чужая валюта: сессия `Failed`, `send_payment` бросает `FnnRpcError`. Повтор хэша — только после `Failed`.

## Фикстуры (AC-0.2)

`fixtures/reference/<метод>.json` — написаны вручную, не ответы ноды. `fixtures/live/<метод>.json` — записаны с живой ноды 2026-12-13 скриптом `packages/fnn/scripts/record-live.ts` (вне `npm test`): `{_source, node, request, response | error, more[]}`; ошибки — объект JSON-RPC. Идентификаторы (ключи, peer id, хэши, подписи, инвойсы, args замков) маскируются при записи: длина, префикс, алфавит и регистр те же, остальное — повтор двух символов, равные значения — равные маски; числа, статусы, тексты ошибок настоящие. Тест держит энтропию токенов ≥16 знаков ниже 3,0. Чистый `list_peers` до `connect_peer` — после `disconnect_peer`. Записаны: `node_info`, `connect_peer`, `list_peers`, `list_channels`, `new_invoice`, `parse_invoice`, `get_payment` (и ошибка «нет сессии»), `open_channel`; `send_payment` — только ошибка. Остальные — этап 2.

## Подтверждено живой пробой

Все подтверждённые факты (форматы, ошибки, минимум 100 CKB, ключ `ckb/key`, рекордер и его guard, маскировка записей) — в [fnn-live.md](fnn-live.md).

## Не подтверждено, этап 2 (нужны монеты)

Открытие канала до `ChannelReady`, балансы; авто-приём (в логе принимающей стороны сумма запроса 0 — проверить); комиссия хопа 5 % и лимиты `max_fee_*`; статусы платежа во времени; `payment_preimage` в `get_payment` после `Success` и после перезапуска; `accept_channel`, `update_channel`; находит ли Artist маршрут через Hub к Wi при приватных адресах (нужен ли `announce_private_addr`); ёмкость ячейки funding на L1.

## Запуск ноды локально

`umask 077`; в каталоге ноды `<dir>/ckb/key` — `openssl rand -hex 32 | tr -d '\n'`; `<dir>/config.yml` — копия `config/testnet/config.yml` релиза, в ней `fiber.listening_addr` = `/ip4/127.0.0.1/tcp/<peer-порт>`, `rpc.listening_addr` = `127.0.0.1:<rpc-порт>`. Пароль ключа — `FIBER_SECRET_KEY_PASSWORD` из `node.env` (`set -a; . node.env; set +a`).

```
RUST_LOG=info nohup <fnn> -c <dir>/config.yml -d <dir> > <dir>/fnn.log 2>&1 & echo $! > <dir>/pid
```
