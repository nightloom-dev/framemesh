# Модуль fnn

- Владелец: unwinned (см. OWNERS)
- Пути: packages/fnn/
- Контракты: docs/architecture/contracts/protocol.md, docs/architecture/contracts/fnn-rpc.md
- Связанные ADR: ADR-0003

## Назначение

Тонкий JSON-RPC клиент `fnn` v0.10.1 на `fetch` (SPEC §2.2) и `FakeFnn` — нода в памяти для unit-тестов. Без зависимостей, окружение не читает.

## Публичный API

- `createFnn(url, { timeout_ms?, signal?, fetch? })` → `Fnn`: по функции на метод. Поля snake_case, суммы — целые shannon, id — `Hex` (pubkey нода печатает без `0x`, нормализуем). `createRpc` — сырой вызов. Числа на проводе: `0x`, без ведущих нулей, ноль — `0x0`.
- Ошибки (по `instanceof`): `FnnRpcError` (code, data), `FnnHttpError`, `FnnBadBodyError`, `FnnTimeoutError`, `FnnNetworkError`, `FnnShapeError` (его подкласс `FnnDuplicateAttrError`: повтор вида атрибута инвойса, которого билдер ноды не допускает, все десять), `FnnRangeError`. Повторов нет; тексты ошибок без параметров запроса (ключ кадра).
- `send_payment({ invoice, max_fee_amount, max_fee_rate?, timeout_seconds? })`. Лимит комиссии = min(`max_fee_amount`, ceil(сумма × `max_fee_rate` / 1000)), ставка по умолчанию 5; хоп с 5 % требует `max_fee_rate >= 50` И `max_fee_amount >= ceil(сумма × 0,05)` (живьём 14.12: без этого `PathFind error: no path found`; комиссия ровно ceil(сумма × 5 %)).
- `Invoice` несёт `created_at_ms` (`data.timestamp`, обязателен), `signed` (есть `signature`; `parse_invoice` берёт и неподписанные) и `has_udt_script`.
- `paidPreimage(payment)` — ключ кадра из `Success`; нет поля — ошибка (SPEC §4.4). `isChannelReady(channel)`.
- `peerIdOf(node_id)`: PeerId = base58(0x12 0x20 ‖ SHA-256(сжатый pubkey)), совпал с 12 из 12 живых пар `list_peers`. `setupChannels`, `parseSetupEnv` — логика `scripts/setup-channels.ts` (см. infra.md).
- `rebalance(cfg)` → `{ needed, artist_before, artist_after, workers[{ role, outcome: paid|skipped|failed, amount, fee, reason? }] }`: если `local_balance` Artist в его единственном готовом канале к Hub < `minBalance` (или `force`), w1..w3 по очереди платят на инвойс Artist (`sha256`, как инвойсы кадров) через Hub: `amount = floor((local − keep) × 10⁶ / (10⁶ + hubFeePpm))` (BigInt), не больше того, что Hub ещё может переслать (`remote_balance` Artist минус оплаченное и зависшее); `max_fee_amount` = комиссия Hub `ceil(amount × hubFeePpm / 10⁶)`, ставка — `feeLimits` (≥ 50). Канала к Hub нет или их два — воркер `skipped`, у Artist — `RebalanceError`. Исход — только по `get_payment`: ошибка `send_payment` или `get_payment` — не исход; «сессии нет» до предела ожидания (60 с) — `failed` «нода не начала платёж»; платёж, идущий на пределе, — `failed` «может ещё пройти». `artist_after` читается с ноды (`null`, если не прочитался). `dryRun` ничего не платит. `parseRebalanceEnv`: `FNN_<РОЛЬ>_RPC`, `HUB_FEE_PPM`, порог `ARTIST_MIN_BALANCE_SHANNONS` (пусто — цена кадра × 24, как в health). Скрипт `npm run rebalance [-- --force] [--dry-run]` запускает оператор, когда живых джобов нет; неизвестный флаг — выход 1 без платежей; код 0, если ни один платёж не упал; в выводе только роли и суммы, ошибка ноды — `safeNodeText(e)`: класс, код JSON-RPC и текст через `maskNodeText` (`<masked>` вместо мультиадресов, IPv4/IPv6 с портом, peer id и цепочек ≥16 букв и цифр, где есть и те и другие: hex с `0x`/`0X` и без, `ckt1…`, `fibt…`; десятичные числа остаются; одна строка, ≤300 симв.); `setup-channels` так же, свои `SetupError` — через `maskNodeText`. `feeLimits(amount, maxFee)`, `MIN_FEE_RATE_PER_MILLE` — пределы комиссии `send_payment`.
- `@framemesh/fnn/fixtures` (только тесты): `FakeFnn`, `checkFixture`, `loadFixture` (`node:fs`).

## FakeFnn (по исходникам v0.10.1 и живым записям)

`new FakeFnn({ autoSettle?, now?, failOpens?, deferConnections?, initLag? })`; `addNode(name, { fee_ppm, currency, addresses, unreachable })` → `Fnn`; `addChannel(a, b, { a, b })`; `settle`, `fail`, `markReady`, `connectPending`, `balance`, `totalBalance`, `nodeId`. Как живая нода: `addresses` пуст; `connect_peer` только по `/ip4/…/tcp/…/p2p/<PeerId>` (по одному `node_id` — отказ, пока адрес не известен), недоступный или неизвестный пир — тихо без связи; `deferConnections` — пир виден после `connectPending()`; `initLag` — пир виден до Init, первый `open_channel` к нему: `feature not found`; `open_channel` (от 100 CKB, пир подключён) сразу отдаёт временный id, канал `NegotiatingFunding` до `markReady(id)` (баланс открывающей = сумма − 100 CKB, принимающей 0); запись принимающей в `only_pending` — не публичная, комиссия 0; `failOpens` оставляет `Closed`. `accept_channel` по любому id: `No channel with temp id … found`. Только `sha256`, один хоп.

- `send_payment` резервирует сумму и комиссию; `settle` двигает балансы, `fail` снимает резерв. Комиссия хопа = ceil(сумма × ppm / 10⁶). ASSUMPTION, вживую не проверено: «max outbound liquidity» в отказе — наибольший баланс одного канала плательщика (на живой ноде может быть сумма каналов).
- Нет маршрута, нехватка баланса, комиссия выше лимита: сессия `Failed`, текст как живой `…PathFind error: no path found`; протухший инвойс, чужая валюта — тоже `Failed`. Повтор хэша — только после `Failed`, иначе `InvalidParameter: Payment session already exists: Hash256(…)`; неизвестный хэш — `InvalidParameter: Payment session not found: Hash256(…)`.

## Фикстуры (AC-0.2)

`fixtures/reference/<метод>.json` — написаны вручную, не ответы ноды. `fixtures/live/<метод>.json` — записаны с живой ноды 2026-12-13 скриптом `packages/fnn/scripts/record-live.ts` (вне `npm test`): `{_source, node, request, response | error, more[]}`; ошибки — объект JSON-RPC. Идентификаторы (ключи, peer id, хэши, подписи, инвойсы, args замков) маскируются при записи: длина, префикс, алфавит и регистр те же, остальное — повтор двух символов; в одном запуске значение держит одну маску, следующий запуск нумерует после уже лежащих файлов (`scripts/mask.ts`): маска никогда не означает два значения; одно значение в разных запусках может получить разные маски; IP/`/ip6/`/`/dns` не-loopback — документационные адреса; числа, статусы, тексты ошибок настоящие. Тест держит энтропию токенов ≥16 знаков ниже 3,0. Чистый `list_peers` до `connect_peer` — после `disconnect_peer`. Записаны все методы SPEC §2.3 (этап 2 — `record-live.ts --pay`, добавляет записи к файлам этапа 1; главный образец — последний успешный): `send_payment` (`Created`, 5 %; в `more` отказ без `max_fee_rate`, повтор после `Success`), `get_payment` (`Failed`, `Inflight`, `Success` с preimage), `update_channel`, `list_channels` с готовыми каналами и записями после `abandon_channel`; `accept_channel` — только ошибка (нода принимает сама).

## Подтверждено живой пробой

Все подтверждённые факты (форматы, ошибки, минимум 100 CKB, ключ `ckb/key`, рекордер и его guard, маскировка записей) — в [fnn-live.md](fnn-live.md).

## Не подтверждено

Срабатывание `timeout_seconds` (платёж идёт 2 с), успешный `accept_channel` (нужна нода без авто-приёма), `payment_preimage` после перезапуска ноды, ёмкость ячейки funding на L1 (на деле: change ≥ 61 CKB и ещё 100 CKB принимающей, см. fnn-live.md).

## Запуск ноды локально

`umask 077`; в каталоге ноды `<dir>/ckb/key` — `openssl rand -hex 32 | tr -d '\n'`; `<dir>/config.yml` — копия `config/testnet/config.yml` релиза, в ней `fiber.listening_addr` = `/ip4/127.0.0.1/tcp/<peer-порт>`, `rpc.listening_addr` = `127.0.0.1:<rpc-порт>`. Пароль ключа — `FIBER_SECRET_KEY_PASSWORD` из `node.env` (`set -a; . node.env; set +a`).

```
RUST_LOG=info nohup <fnn> -c <dir>/config.yml -d <dir> > <dir>/fnn.log 2>&1 & echo $! > <dir>/pid
```
