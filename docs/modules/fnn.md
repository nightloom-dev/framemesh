# Модуль fnn

- Владелец: unwinned (см. OWNERS)
- Пути: packages/fnn/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0003

## Назначение

Тонкий JSON-RPC клиент ноды `fnn` v0.10.1 на `fetch` (SPEC §2.2) и `FakeFnn` — ноды в памяти для unit-тестов coordinator и worker. Без зависимостей, окружение не читает: URL даёт вызывающий.

## Публичный API

- `createFnn(url, { timeout_ms?, signal?, fetch? })` → `Fnn`: по функции на метод. Поля snake_case, суммы — целые shannon, id — `Hex` (`0x`, нижний регистр; нода печатает pubkey без `0x`, нормализуем здесь). `createRpc` — сырой вызов. Числа на проводе пишем как нода их парсит: `0x`, без ведущих нулей, ноль — `0x0`.
- Ошибки (по `instanceof`): `FnnRpcError` (code, data), `FnnHttpError`, `FnnBadBodyError`, `FnnTimeoutError`, `FnnNetworkError`, `FnnShapeError`, `FnnRangeError` (число > 2^53 или < 0). Повторов нет. Тексты ошибок не содержат параметров запроса (ключ кадра).
- `send_payment({ invoice, max_fee_amount, max_fee_rate?, timeout_seconds? })`. Лимит комиссии ноды = min(`max_fee_amount`, ceil(сумма × `max_fee_rate` / 1000)), ставка по умолчанию 5 (0,5 %). Платёж через хоп с 5 % требует `max_fee_rate >= 50` И `max_fee_amount >= ceil(сумма × 0,05)`.
- `paidPreimage(payment)` — ключ кадра из `Success`; нет поля — ошибка (SPEC §4.4). `isChannelReady(channel)`.
- Второй вход `@framemesh/fnn/fixtures` (только тесты; сервер его не импортирует): `FakeFnn`, `checkFixture`, `loadFixture` (`node:fs`).

## FakeFnn (по исходникам v0.10.1)

`new FakeFnn({ autoSettle?, now? })` (часы — `Date.now`, двигаются fake timers); `addNode(name, { fee_ppm, currency })` → `Fnn`; `addChannel(a, b, { a, b })`; `settle`, `fail`, `balance` (свободный), `totalBalance` (с учётом резерва), `nodeId`. `open_channel`/`accept_channel` бросают ошибку: каналы только через `addChannel`. Только `sha256`, один хоп, без графа.

- `send_payment`: сумма (и комиссия на первом хопе) резервируются при отправке; `settle` двигает балансы (плательщик −(сумма+комиссия), хоп +комиссия, получатель +сумма), `fail` снимает резерв. Комиссия хопа = ceil(сумма × ppm / 10⁶) по его исходящему каналу; лимит — как выше. Первый ответ `Created`, затем `Inflight` (`fee` уже стоит), `Success` с preimage (остаётся) или `Failed`.
- Оплата своего инвойса: сессия `Failed`, ошибка «allow_self_payment is not enabled, can not pay to self» (`fiber/graph.rs`).
- Нет маршрута, нехватка баланса, комиссия выше лимита, протухший инвойс, чужая валюта: сессия `Failed`, `send_payment` бросает `FnnRpcError`. Повтор того же хэша разрешён только после `Failed`, иначе «Payment session already exists».
- `new_invoice`: чужая валюта и повтор хэша — ошибка; всегда кладёт `payee_node_id`; те же проверки входа, что у клиента. Срок: `expiry_seconds`, без срока не протухает. Выключенный канал не маршрутизирует.

## Фикстуры (AC-0.2)

`fixtures/reference/<метод>.json` — `{_source, request, response}`, написаны вручную по справочнику, **не ответы ноды**, значения фальшивые. `fixtures/live/` — записанные реальные ответы (задача живой пробы); `src/fixtures.test.ts` прогоняет оба каталога через разбор ответа; тест «по ответу на метод в `live/`» — `todo`, его включает проба.

## Таблица методов

Запрос: `params: [объект]` (без параметров — `[]`); числа `0x`-hex, Hash256 `0x`-hex, Pubkey без `0x`. Колонка «Исходники» — что подтверждает код тега v0.10.1 (`fiber-json-types`, `fiber-lib/src/rpc`, `fiber/payment.rs`); «Живая проба» у всех строк: не подтверждено живой пробой.

| Метод | Шлём | Читаем | Исходники | Живая проба |
| --- | --- | --- | --- | --- |
| `node_info` | — | `pubkey`, `version`, `addresses`, `chain_hash`, `tlc_fee_proportional_millionths`, `channel_count`, `peers_count` | поля и hex-типы (`info.rs`) | не подтверждено живой пробой |
| `connect_peer` | `pubkey`/`address`, `save` | `None` | `peer.rs` | не подтверждено живой пробой |
| `list_peers` | — | `peers[].pubkey`, `.address` | `peer.rs` | не подтверждено живой пробой |
| `open_channel` | `pubkey`, `funding_amount`, `public`, `tlc_*` | `temporary_channel_id` | `channel.rs` | не подтверждено живой пробой |
| `accept_channel` | `temporary_channel_id`, `funding_amount`, `tlc_fee_proportional_millionths` | `channel_id` | `channel.rs` | не подтверждено живой пробой |
| `list_channels` | `pubkey`, `include_closed`, `only_pending` | `channels[]`: `channel_id`, `pubkey`, `state.state_name`, балансы, `channel_outpoint`, `enabled` | состояние — `{state_name, state_flags}`, баланс `u128` hex | не подтверждено живой пробой |
| `update_channel` | `channel_id`, `enabled`, `tlc_expiry_delta`, `tlc_minimum_value`, `tlc_fee_proportional_millionths` | `None` | `channel.rs` | не подтверждено живой пробой |
| `new_invoice` | `amount`, `currency`, `description`, `payment_preimage`, `hash_algorithm`, `expiry` | `invoice_address`, `invoice` | `rpc/invoice.rs` | не подтверждено живой пробой |
| `parse_invoice` | `invoice` | `invoice` | то же | не подтверждено живой пробой |
| `send_payment` | `invoice`, `max_fee_amount`, `max_fee_rate`, `timeout` | `payment_hash`, `status`, `payment_preimage`, `fee`, `failed_error`, `created_at`, `last_updated_at` | `fiber/payment.rs` | не подтверждено живой пробой |
| `get_payment` | `payment_hash` | те же поля | `GetPaymentCommandResult` | не подтверждено живой пробой |

## Что отвечают исходники тега v0.10.1

- Pubkey печатается без `0x`; на вход принимается оба вида (`serde_utils.rs`). В SPEC §2.3 поле зовётся `node_id`, в ноде — `pubkey`.
- В `Channel` нет funding tx: есть `channel_outpoint` (`Option`, molecule OutPoint = hash ‖ index LE, 36 байт). `funding_tx` = первые 32 байта (наш вывод).
- `new_invoice` подписывает ключом ноды и кладёт `payee_public_key` (`rpc/invoice.rs`); `parse_invoice` на ноде плательщика отдаёт его для каждого инвойса, сделанного воркером через `new_invoice` (ключ лежит в самой строке инвойса); отсутствовать он может только у инвойса, собранного без ключа ноды. `null` в клиенте остаётся законным путём «отказать». Атрибуты — внешне размеченные enum snake_case (`[{"description":"…"}]`); `expiry_time` — секунды hex. Нет `hash_algorithm` → `ckb_hash`.
- Валюта проверяется в `new_invoice` (`rpc/invoice.rs`) и в `send_payment` (`fiber/payment.rs`); повтор `payment_hash` — «invoice already exists»; просроченный инвойс — «invoice is expired».
- Лимит комиссии — min(`max_fee_amount`, ceil(сумма × ставка / 1000)), ставка по умолчанию 5 (`payment.rs`, `DEFAULT_MAX_FEE_RATE`; `fee.rs`: округление вверх). Комиссия хопа — ceil(сумма × ppm / 10⁶) по исходящему каналу хопа.
- Ошибка маршрута/баланса: сессия `Failed`, `send_payment` отвечает ошибкой JSON-RPC. Повтор того же хэша — только после `Failed`, иначе «Payment session already exists». Первый ответ `send_payment` — `Created`, затем `Inflight`, `Success | Failed`. `payment_preimage` — `Option`, появляется с `Success`. `routers` — только в debug-сборке, не читаем.
- Статусы платежа — PascalCase. `state_name` канала: README — PascalCase, макрос флагов — SCREAMING_SNAKE; `isChannelReady` терпит оба.
- Единицы: суммы — shannon, `timeout` платежа — секунды, `tlc_expiry_delta` — миллисекунды, `created_at` — мс. Числа: `0x`, без ведущих нулей, `0x0` допустим.

## Открыто для живой пробы

Форма `params` (`[объект]`), реальные тексты и коды ошибок JSON-RPC, регистр `state_name`, возвращает ли `get_payment` preimage после перезапуска ноды.
