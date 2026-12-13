# fnn: живая проба, рекордер, каналы

Вынесено из `fnn.md` (лимит размера). Владелец unwinned, пути `packages/fnn/`. Топология и скрипт каналов — `docs/modules/infra.md`.

## Подтверждено живой пробой (v0.10.1, Pudge, 2026-12-13)

- Числа в ответах — `0x`-hex (суммы, время, счётчики); pubkey — hex без `0x`; запрос — `params: [объект]`, без параметров `[]`. Ошибки: код `-32000`, только `message`, `data` нет.
- `node_info`: плюс поля `default_funding_lock_script` (lock для L1: secp256k1-blake160, args = 20 байт), `features`, `commit_hash`. `addresses` пуст, пока нода не объявила публичный адрес: `connect_peer` только с полным адресом `/ip4/127.0.0.1/tcp/<порт>/p2p/<PeerId>` (PeerId — в логе старта). `list_peers` показывает 2 bootnode-пира; адрес входящего пира — с эфемерным портом.
- `new_invoice` (`expiry` в запросе, `hash_algorithm: sha256`): `invoice.signature` — строка, `data.attrs` — `description`, `expiry_time`, `final_htlc_minimum_expiry_delta`, `hash_algorithm`, `payee_public_key`. `parse_invoice` на другой ноде отдаёт ключ получателя: да, несёт.
- `send_payment` без канала: сразу ошибка `Send payment error: Failed to build route, Insufficient balance: max outbound liquidity 0 is insufficient, required amount: <n>`, а `get_payment` по хэшу даёт сессию `Failed` с тем же `failed_error`, `fee 0x0`, `payment_preimage: null`. Неизвестный хэш: `InvalidParameter: Payment session not found: Hash256(0x…)`.
- `list_channels`: `only_pending` и `include_closed` вместе — ошибка «mutually exclusive»; `channel_outpoint: null` до фондирования. Пока канал согласуется (`list_channels.json`, `more`): у открывающей ноды он виден и без флагов, состояние `NegotiatingFunding`, `state_flags` пуст, `node_info.channel_count` = `0x1` (`node_info.json`, `more`); у принимающей — только с `only_pending` (`is_acceptor: true`).
- `open_channel` без монет НЕ падает: при сумме ≥ минимума создаёт `NegotiatingFunding` и отдаёт `temporary_channel_id`; на принимающей стороне запись висит с `is_acceptor`, `enabled: false`. Минимум суммы канала: 100 CKB (10 000 000 000 shannon): меньше — ошибка `The funding amount (…) should be greater than or equal to 10000000000`.
- Исходники (`config.rs`): авто-приём канала, если входящая сумма ≥ 100 CKB (`open_channel_auto_accept_min_ckb_funding_amount`); принимающая нода вносит 100 CKB (99 занятая ёмкость + 1 на закрытие). Сумма открывающего включает его резерв ~100 CKB, т.е. баланс канала = сумма − 100 CKB.

- Из исходников (живой пробой не проверено): единицы — суммы shannon, `tlc_expiry_delta` в миллисекундах, `timeout` платежа в секундах; `funding_tx` = первые 32 байта `channel_outpoint`. Тексты ошибок: оплата себе — `allow_self_payment is not enabled, can not pay to self`; протухший инвойс — `invoice is expired`; повтор хэша инвойса — `invoice already exists`; повтор платежа — `Payment session already exists`.
- `abandon_channel({channel_id})` (сырым вызовом, `live/extra/abandon_channel.json`): свежий временный канал снимает (`null`) — из обычного списка он исчезает, в `only_pending` остаётся. Старые записи открывающей ноды — неудавшееся открытие, `Closed` + `FUNDING_ABORTED`: финальные, профинансировать нельзя, RPC их не убирает, чистит только свежее хранилище (`rpc/channel.rs`). Запись принимающей ноды — входящий запрос в памяти: нода сбрасывает ожидающие входящие запросы пира, когда пир отключается, и при рестарте (`fiber/network.rs`); рекордер в конце отключает и подключает Artist на Hub.
- Маскировка записей ломает три связи, на которые тесты по `live/` опираться не могут: sha256(preimage) = hash, контрольные суммы bech32 у инвойса, ключ ноды → peer id. `chain_hash` и `code_hash` — публичные константы (генезис тестовой сети; secp256k1_blake160), замаскированы ради простого правила энтропии.
- Рекордер `scripts/record-live.ts --no-coins <каталог нод>` (env: `FNN_ARTIST_RPC`, `FNN_HUB_RPC`, `FNN_W1_RPC`, `CKB_RPC_URL=https://testnet.ckbapp.dev/`) отказывается работать без режима, при готовом/фондированном канале или при ≥ 100 CKB под lock любой ноды (read-only `get_cells_capacity`) или если `get_block_hash 0x0` у `CKB_RPC_URL` не равен `chain_hash` нод; любое сомнение (в т.ч. таймаут) — отказ, проверка повторяется перед `send_payment` и `open_channel`. Предел: отстающий индексатор покажет меньше монет.
- Ключ `ckb/key` — 64 hex без `\n`, при старте шифруется на месте (файл 77 байт); RPC без авторизации.

## Каналы и топология (задача 920.23)

- Пир набирается только по `/ip4/<ip>/tcp/<порт>/p2p/<PeerId>`; `connect_peer` возвращается, когда набор встал в очередь, и не сообщает о сбое (исходники). `open_channel` до Init пира падает: скрипт ждёт пиров в `list_peers` и только потом открывает.
- `peerIdOf`: base58(0x12 0x20 ‖ SHA-256(сжатый pubkey)), совпал со всеми живыми парами `list_peers` трёх нод.
- Запись неудавшегося открытия видна только с `only_pending`: `Closed`, `local_balance` = сумма, `is_public: false`, комиссия 0.
- Канал, который принимающая сторона не приняла, нода снимает примерно через сутки: выход — `abandon_channel` на открывающей, запуск скрипта заново.
