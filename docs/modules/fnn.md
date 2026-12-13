# Модуль fnn

- Владелец: unwinned (см. OWNERS)
- Пути: packages/fnn/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0003

## Назначение

Тонкий JSON-RPC клиент `fnn` v0.10.1 на `fetch` (SPEC §2.2) и `FakeFnn` — нода в памяти для unit-тестов. Без зависимостей, окружение не читает.

## Публичный API

- `createFnn(url, { timeout_ms?, signal?, fetch? })` → `Fnn`: по функции на метод. Поля snake_case, суммы — целые shannon, id — `Hex` (pubkey нода печатает без `0x`, нормализуем). `createRpc` — сырой вызов. Числа на проводе: `0x`, без ведущих нулей, ноль — `0x0`.
- Ошибки (по `instanceof`): `FnnRpcError` (code, data), `FnnHttpError`, `FnnBadBodyError`, `FnnTimeoutError`, `FnnNetworkError`, `FnnShapeError`, `FnnRangeError`. Повторов нет; тексты ошибок без параметров запроса (ключ кадра).
- `send_payment({ invoice, max_fee_amount, max_fee_rate?, timeout_seconds? })`. Лимит комиссии = min(`max_fee_amount`, ceil(сумма × `max_fee_rate` / 1000)), ставка по умолчанию 5; хоп с 5 % требует `max_fee_rate >= 50` И `max_fee_amount >= ceil(сумма × 0,05)` (исходники, вживую не проверено).
- `paidPreimage(payment)` — ключ кадра из `Success`; нет поля — ошибка (SPEC §4.4). `isChannelReady(channel)`.
- `@framemesh/fnn/fixtures` (только тесты): `FakeFnn`, `checkFixture`, `loadFixture` (`node:fs`).

## FakeFnn (по исходникам v0.10.1)

`new FakeFnn({ autoSettle?, now? })`; `addNode(name, { fee_ppm, currency })` → `Fnn`; `addChannel(a, b, { a, b })`; `settle`, `fail`, `balance`, `totalBalance`, `nodeId`. `open_channel`/`accept_channel` бросают ошибку: каналы только через `addChannel`. Только `sha256`, один хоп.

- `send_payment` резервирует сумму и комиссию; `settle` двигает балансы, `fail` снимает резерв. Комиссия хопа = ceil(сумма × ppm / 10⁶).
- Нет маршрута, нехватка баланса, комиссия выше лимита, протухший инвойс, чужая валюта: сессия `Failed`, `send_payment` бросает `FnnRpcError`. Повтор хэша — только после `Failed`.

## Фикстуры (AC-0.2)

`fixtures/reference/<метод>.json` — написаны вручную, не ответы ноды. `fixtures/live/<метод>.json` — записаны с живой ноды 2026-12-13 скриптом `packages/fnn/scripts/record-live.ts` (вне `npm test`): `{_source, node, request, response | error, more[]}`; ошибки — объект JSON-RPC. Идентификаторы (ключи, peer id, хэши, подписи, инвойсы, args замков) маскируются при записи: длина, префикс, алфавит и регистр те же, остальное — повтор двух символов, равные значения — равные маски; числа, статусы, тексты ошибок настоящие. Тест держит энтропию токенов ≥16 знаков ниже 3,0. Чистый `list_peers` до `connect_peer` — после `disconnect_peer`. Записаны: `node_info`, `connect_peer`, `list_peers`, `list_channels`, `new_invoice`, `parse_invoice`, `get_payment` (и ошибка «нет сессии»), `open_channel`; `send_payment` — только ошибка. Остальные — этап 2.

## Подтверждено живой пробой (v0.10.1, Pudge, 2026-12-13)

- Числа в ответах — `0x`-hex (суммы, время, счётчики); pubkey — hex без `0x`; запрос — `params: [объект]`, без параметров `[]`. Ошибки: код `-32000`, только `message`, `data` нет.
- `node_info`: плюс поля `default_funding_lock_script` (lock для L1: secp256k1-blake160, args = 20 байт), `features`, `commit_hash`. `addresses` пуст, пока нода не объявила публичный адрес: `connect_peer` только с полным адресом `/ip4/127.0.0.1/tcp/<порт>/p2p/<PeerId>` (PeerId — в логе старта). `list_peers` показывает 2 bootnode-пира; адрес входящего пира — с эфемерным портом.
- `new_invoice` (`expiry` в запросе, `hash_algorithm: sha256`): `invoice.signature` — строка, `data.attrs` — `description`, `expiry_time`, `final_htlc_minimum_expiry_delta`, `hash_algorithm`, `payee_public_key`. `parse_invoice` на другой ноде отдаёт ключ получателя: да, несёт.
- `send_payment` без канала: сразу ошибка `Send payment error: Failed to build route, Insufficient balance: max outbound liquidity 0 is insufficient, required amount: <n>`, а `get_payment` по хэшу даёт сессию `Failed` с тем же `failed_error`, `fee 0x0`, `payment_preimage: null`. Неизвестный хэш: `InvalidParameter: Payment session not found: Hash256(0x…)`.
- `list_channels`: `only_pending` и `include_closed` вместе — ошибка «mutually exclusive»; `channel_outpoint: null` до фондирования. Пока канал согласуется (`list_channels.json`, `more`): у открывающей ноды он виден и без флагов, состояние `NegotiatingFunding`, `state_flags` пуст, `node_info.channel_count` = `0x1` (`node_info.json`, `more`); у принимающей — только с `only_pending` (`is_acceptor: true`).
- `open_channel` без монет НЕ падает: при сумме ≥ минимума создаёт `NegotiatingFunding` и отдаёт `temporary_channel_id`; на принимающей стороне запись висит с `is_acceptor`, `enabled: false`. Минимум суммы канала: 100 CKB (10 000 000 000 shannon): меньше — ошибка `The funding amount (…) should be greater than or equal to 10000000000`.
- Ключ `ckb/key` — 64 hex без `\n`, при старте шифруется на месте (файл 77 байт); RPC без авторизации.
- Исходники (`config.rs`): авто-приём канала, если входящая сумма ≥ 100 CKB (`open_channel_auto_accept_min_ckb_funding_amount`); принимающая нода вносит 100 CKB (99 занятая ёмкость + 1 на закрытие). Сумма открывающего включает его резерв ~100 CKB, т.е. баланс канала = сумма − 100 CKB.

- Из исходников (живой пробой не проверено): единицы — суммы shannon, `tlc_expiry_delta` в миллисекундах, `timeout` платежа в секундах; `funding_tx` = первые 32 байта `channel_outpoint`. Тексты ошибок: оплата себе — `allow_self_payment is not enabled, can not pay to self`; протухший инвойс — `invoice is expired`; повтор хэша инвойса — `invoice already exists`; повтор платежа — `Payment session already exists`.
- `abandon_channel({channel_id})` (сырым вызовом, `live/extra/abandon_channel.json`): свежий временный канал снимает (`null`) — из обычного списка он исчезает, в `only_pending` остаётся. Старые записи открывающей ноды — неудавшееся открытие, `Closed` + `FUNDING_ABORTED`: финальные, профинансировать нельзя, RPC их не убирает, чистит только свежее хранилище (`rpc/channel.rs`). Запись принимающей ноды — входящий запрос в памяти: нода сбрасывает ожидающие входящие запросы пира, когда пир отключается, и при рестарте (`fiber/network.rs`); рекордер в конце отключает и подключает Artist на Hub.
- Маскировка записей ломает три связи, на которые тесты по `live/` опираться не могут: sha256(preimage) = hash, контрольные суммы bech32 у инвойса, ключ ноды → peer id. `chain_hash` и `code_hash` — публичные константы (генезис тестовой сети; secp256k1_blake160), замаскированы ради простого правила энтропии.
- Рекордер `scripts/record-live.ts --no-coins <каталог нод>` (env: `FNN_ARTIST_RPC`, `FNN_HUB_RPC`, `FNN_W1_RPC`, `CKB_RPC_URL=https://testnet.ckbapp.dev/`) отказывается работать без режима, при готовом/фондированном канале или при ≥ 100 CKB под lock любой ноды (read-only `get_cells_capacity`) или если `get_block_hash 0x0` у `CKB_RPC_URL` не равен `chain_hash` нод; любое сомнение (в т.ч. таймаут) — отказ, проверка повторяется перед `send_payment` и `open_channel`. Предел: отстающий индексатор покажет меньше монет.

## Не подтверждено, этап 2 (нужны монеты)

Открытие канала до `ChannelReady`, балансы; авто-приём (в логе принимающей стороны сумма запроса 0 — проверить); комиссия хопа 5 % и лимиты `max_fee_*`; статусы платежа во времени; `payment_preimage` в `get_payment` после `Success` и после перезапуска; `accept_channel`, `update_channel`; находит ли Artist маршрут через Hub к Wi при приватных адресах (нужен ли `announce_private_addr`); ёмкость ячейки funding на L1.

## Запуск ноды локально

`umask 077`; в каталоге ноды `<dir>/ckb/key` — `openssl rand -hex 32 | tr -d '\n'`; `<dir>/config.yml` — копия `config/testnet/config.yml` релиза, в ней `fiber.listening_addr` = `/ip4/127.0.0.1/tcp/<peer-порт>`, `rpc.listening_addr` = `127.0.0.1:<rpc-порт>`. Пароль ключа — `FIBER_SECRET_KEY_PASSWORD` из `node.env` (`set -a; . node.env; set +a`).

```
RUST_LOG=info nohup <fnn> -c <dir>/config.yml -d <dir> > <dir>/fnn.log 2>&1 & echo $! > <dir>/pid
```
