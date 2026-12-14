# fnn: живая проба, рекордер, каналы

Стенд с настоящими нодами: [coordinator-live.md](coordinator-live.md).

Вынесено из `fnn.md` (лимит размера). Владелец unwinned, пути `packages/fnn/`. Топология и скрипт каналов — `docs/modules/infra.md`.

## Подтверждено живой пробой (v0.10.1, Pudge, 2026-12-13)

- Числа в ответах — `0x`-hex (суммы, время, счётчики); pubkey — hex без `0x`; запрос — `params: [объект]`, без параметров `[]`. Ошибки: код `-32000`, только `message`, `data` нет.
- `node_info`: плюс поля `default_funding_lock_script` (lock для L1: secp256k1-blake160, args = 20 байт), `features`, `commit_hash`. `addresses` пуст, пока нода не объявила публичный адрес: `connect_peer` только с полным адресом `/ip4/127.0.0.1/tcp/<порт>/p2p/<PeerId>` (PeerId — в логе старта). `list_peers` показывает 2 bootnode-пира; адрес входящего пира — с эфемерным портом.
- `new_invoice` (`expiry` в запросе, `hash_algorithm: sha256`): `invoice.signature` — строка, `data.attrs` — `description`, `expiry_time`, `final_htlc_minimum_expiry_delta`, `hash_algorithm`, `payee_public_key`. `parse_invoice` на другой ноде отдаёт ключ получателя: да, несёт.
- `send_payment` без канала: сразу ошибка `Send payment error: Failed to build route, Insufficient balance: max outbound liquidity 0 is insufficient, required amount: <n>`, а `get_payment` по хэшу даёт сессию `Failed` с тем же `failed_error`, `fee 0x0`, `payment_preimage: null`. Неизвестный хэш: `InvalidParameter: Payment session not found: Hash256(0x…)`.
- `list_channels`: `only_pending` и `include_closed` вместе — ошибка «mutually exclusive»; `channel_outpoint: null` до фондирования. Пока канал согласуется (`list_channels.json`, `more`): у открывающей ноды он виден и без флагов, состояние `NegotiatingFunding`, `state_flags` пуст, `node_info.channel_count` = `0x1` (`node_info.json`, `more`); у принимающей — только с `only_pending` (`is_acceptor: true`).
- `open_channel` без монет НЕ падает: при сумме ≥ минимума создаёт `NegotiatingFunding` и отдаёт `temporary_channel_id`; на принимающей стороне запись висит с `is_acceptor`, `enabled: false`. Минимум суммы канала: 100 CKB (10 000 000 000 shannon): меньше — ошибка `The funding amount (…) should be greater than or equal to 10000000000`.
- Исходники (`config.rs`): авто-приём канала, если входящая сумма ≥ 100 CKB (`open_channel_auto_accept_min_ckb_funding_amount`); принимающая нода вносит 100 CKB (99 занятая ёмкость + 1 на закрытие). Сумма открывающего включает его резерв ~100 CKB, т.е. баланс канала = сумма − 100 CKB.

- Из исходников (вживую не проверено): `tlc_expiry_delta` в миллисекундах; `funding_tx` = первые 32 байта `channel_outpoint`; ошибки: оплата себе — `allow_self_payment is not enabled, can not pay to self`, протухший инвойс — `invoice is expired`, повтор хэша инвойса — `invoice already exists`.
- `abandon_channel({channel_id})` (сырым вызовом, `live/extra/abandon_channel.json`): свежий временный канал снимает (`null`) — из обычного списка он исчезает, в `only_pending` остаётся. Старые записи открывающей ноды — неудавшееся открытие, `Closed` + `FUNDING_ABORTED`: финальные, профинансировать нельзя, RPC их не убирает, чистит только свежее хранилище (`rpc/channel.rs`). Запись принимающей ноды — входящий запрос в памяти: нода сбрасывает ожидающие входящие запросы пира, когда пир отключается, и при рестарте (`fiber/network.rs`); рекордер в конце отключает и подключает Artist на Hub.
- Маскировка (`scripts/mask.ts`): в запуске значение держит одну маску, следующий запуск нумерует после уже лежащих файлов: маска никогда не означает два значения; любой не-loopback IP, `/ip6/`, `/dns` → `203.0.113.N`, `2001:db8::N`, `hostN.invalid`, кроме bootnode релиза. Связи sha256(preimage) = hash, bech32-суммы инвойса, ключ ноды → peer id в записях не держатся. `chain_hash`, `code_hash` — публичные константы, замаскированы ради простого правила энтропии.
- Рекордер `scripts/record-live.ts --no-coins|--pay <каталог нод>` (env: `FNN_{ARTIST,HUB,W1}_RPC`, `CKB_RPC_URL=https://testnet.ckbapp.dev/`): оба режима только на Pudge (`chain_hash` нод = `PUDGE_CHAIN_HASH` = `get_block_hash 0x0` у `CKB_RPC_URL`); `--no-coins` отказывает ещё при готовом/фондированном канале или ≥ 100 CKB под lock ноды (read-only `get_cells_capacity`); любое сомнение, в т.ч. таймаут, — отказ. `send_payment`, `open_channel`, `accept_channel` идут только через `guarded()` (защита перед каждым). `--pay` добавляет записи к файлам стадии 1.
- Ключ `ckb/key` — 64 hex без `\n`, при старте шифруется (77 байт); RPC без авторизации.

## Каналы и топология (задача 920.23)

- Пир набирается только по `/ip4/<ip>/tcp/<порт>/p2p/<PeerId>`; `connect_peer` возвращается, когда набор встал в очередь, и не сообщает о сбое (исходники). `open_channel` до Init пира падает: скрипт ждёт пиров в `list_peers` и только потом открывает.
- `peerIdOf`: base58(0x12 0x20 ‖ SHA-256(сжатый pubkey)), совпал со всеми живыми парами `list_peers` трёх нод.
- Запись неудавшегося открытия видна только с `only_pending`: `Closed` + `FUNDING_ABORTED`, `local_balance` = сумма, `is_public: false`, комиссия 0 (`list_channels.json`, `more`; `rpc/channel.rs:306, 312-320, 470-497` по ревью). Запись принимающей — `NegotiatingFunding`, `is_public: false`, комиссия 0 (FakeFnn так же).

## Стадия 2: монеты, каналы, платёж (2026-12-14)

Источник: [ф] фикстура, [ж] журнал ноды, [з] замер скриптом 14.12 (вне репо), [р] расчёт.

- **ccc** [з] (`@ckb-ccc/ccc`, `~/.local/share/framemesh/tools`): `Transaction.from({outputs:[],outputsData:[]})`, `addOutput({capacity: fixedPointFrom("1010"), lock})`, `completeInputsByCapacity`, `completeFeeBy(signer, 1000)`, `signer.sendTransaction` → хэш; `getTransaction().status` = `committed` через ~30 с. Одна транзакция на три ноды: комиссия 682 shannon.
- **Суммы** [ж]: 1010/1010/110 не хватило: `can not create change cell, left capacity=9.99999645` (нужен change ≥ 61 CKB); хватило artist 1110, hub 1010, w1 210. Принимающая блокирует 100 CKB, баланс канала у неё 0, у открывающей сумма − 100 [ф `list_channels.json`]. Её единственная ячейка занята первым фондированием: второй приём — `need more capacity, value=100.0`, без повтора, канал исчезает [ж]: каналы открывать по одному.
- **До `ChannelReady` с обеих сторон** [з]: artist→hub 63 с, hub→w1 ~120 с, hub→w2 55 с, hub→w3 ~2 мин; состояния `NegotiatingFunding` → `CollaboratingFundingTx` → `AwaitingTxSignatures` → `AwaitingChannelReady` → `ChannelReady` [з].
- **Комиссия** [ф `list_channels.json`]: 50000 на стороне hub в hub→wi, остальные стороны 1000. `announce_private_addr` не понадобился (каналы публичные) [з].
- **Платёж, 10 CKB** [ф `send_payment.json`, `get_payment.json`]: ответ `Created` (`preimage: null`, `fee` посчитан), затем `Inflight` → `Success` за 1–3 с (опрос раз в секунду), `payment_preimage` приходит с `Success`. Комиссия ровно 5 %: 50 000 000; 1 000 000 001 → 50 000 001 = ceil [ф].
- **Лимит** [ф, `more`]: без `max_fee_rate` (по умолчанию 5), с 49, с `max_fee_amount` 49 999 999 при 50 — `Send payment error: Failed to build route, PathFind error: no path found`, сессия `Failed`, `fee 0`. Нужны `max_fee_rate ≥ 50` И `max_fee_amount ≥ ceil(сумма × 0,05)`: SPEC §4.4 (только `max_fee_amount`) через Hub не проходит.
- **Повтор хэша**: после `Failed` — новая сессия, прошла [з]; после `Success` — `InvalidParameter: Payment session already exists: Hash256(0x…) with payment session status: Success` [ф]. `timeout_seconds` 1 принято, платёж прошёл [ф, `timeout: 0x1`]; срабатывание не вызвано.
- `update_channel` → `null` [ф]; `accept_channel` по неизвестному id → `Invalid parameter: No channel with temp id Hash256(0x…) found` [ф]: нода принимает сама.
- **Пять нод, фаза A (920.52)** [з]: w2 (RPC 18527), w3 (18627); hub→w2 и hub→w3 по 300 CKB, fee 50000; для двух открытий hub нужно 760 CKB на L1, w2/w3 по 210. Платёж 10 CKB до w2 и w3: fee 50 000 000, ~0,5 с. Маршрут до w3 появился не сразу: первый платёж `no path found`, через несколько минут прошёл (граф узнаёт канал не мгновенно).
