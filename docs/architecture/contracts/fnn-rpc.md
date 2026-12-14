# Контракт RPC `fnn` v0.10.1

JSON-RPC поверхность `fnn` v0.10.1, которую использует Framemesh (SPEC §2.2, §2.3). Владелец — unwinned; правка — ADR,
принятый обоими лидами. Контракт — типы `packages/fnn/src/types.ts`, код `client.ts`, `codec.ts`, `errors.ts` и живые
фикстуры `packages/fnn/fixtures/live/` (ответы v0.10.1 на Pudge, значения замаскированы); здесь — сводка того, что код
делает сейчас, без новых решений.

## Транспорт

- JSON-RPC 2.0 поверх HTTP `POST`, `content-type: application/json`, без авторизации. Адрес в SPEC §2.2 по умолчанию —
  `127.0.0.1:8227`; наружу не публикуется (SPEC §3.3, AC-16).
- Клиент адреса по умолчанию не знает: `createFnn(url, opts)` берёт URL у вызывающего (coordinator, worker и
  `setup-channels` — из `FNN_<РОЛЬ>_RPC`, роли artist, hub, w1, w2, w3; coordinator требует http(s) URL).
- Тело запроса: `{"jsonrpc":"2.0","id":<n>,"method":…,"params":…}`. `params` — всегда массив: для методов без параметров
  `[]`, для остальных массив из одного объекта `[{…}]`. `id` — счётчик с 1 на экземпляр клиента; в ответе он обязан
  совпасть.
- Поля с `undefined` в запрос не попадают. Ретраев нет; паузой опроса `get_payment` управляет coordinator.
- Таймаут запроса — `timeout_ms`, по умолчанию 10 000 мс (`DEFAULT_TIMEOUT_MS`); есть своя отмена через `signal`.
- Успешный ответ — только HTTP 200 с телом JSON.

## Форматы и единицы

| Что | На проводе | В типизированном слое |
| --- | --- | --- |
| числа (суммы, счётчики, время, комиссии) | `0x` + hex без ведущих нулей, ноль — `0x0` | `number`, целое до 2^53; больше — `FnnRangeError` |
| суммы | shannon (1 CKB = 10^8 shannon) | `Shannons` (целое число) |
| хэши и id канала, `payment_hash`, `payment_preimage`, `chain_hash` | `0x` + 64 hex | `Hex`, нижний регистр |
| pubkey ноды | 66 hex **без** `0x` (так печатает нода) | `node_id` (у канала `peer_node_id`, у инвойса `payee_node_id`): `Hex` с `0x`; в запрос уходит без `0x` |
| `channel_outpoint` | 36 байт hex (хэш транзакции ‖ индекс) или `null` | `Hex` или `null`; `funding_tx` = первые 32 байта |
| время (`created_at`, `last_updated_at`, `data.timestamp`) | hex-число, мс | `number` |
| инвойс | строка `invoice_address` (валюта `Fibt` на Pudge) | `string` как есть |
| peer id | в `node_info` не приходит (`addresses` пуст); в `list_peers` — хвост `address` (`/ip4/…/tcp/…/p2p/<PeerId>`) | `string` из `peerIdOf(node_id)` |

Хэши, id и pubkey принимаются в любом регистре, с `0x` или без, длина проверяется; числа — только с `0x`. `bigint` наружу
не выходит: `readQuantity` (`hex.ts`) читает через `BigInt` лишь для проверки диапазона.
Атрибуты инвойса приходят списком одноключевых объектов (`{"description": …}`); из них читаются `description`,
`hash_algorithm` (нет атрибута — `ckb_hash`), `payee_public_key`, `expiry_time`, `udt_script` (только наличие).
Повтор атрибута из десяти запрещённых (`SINGLE_ATTRS`) — `FnnDuplicateAttrError`. Валюты: `Fibb`, `Fibt`, `Fibd`.

## Методы

Все 11 методов клиента совпадают со списком SPEC §2.3. Фикстура — `fixtures/live/<метод>.json`; её `request` — первый
элемент `params` (`packages/fnn/scripts/record-live.ts`), для методов без параметров там `{}`, а на провод ушло `[]`.
«Кто вызывает» — рабочий код; `record-live.ts` зовёт все методы ради записи фикстур.

| Метод | Кто вызывает (по коду) | Параметры, которые шлёт клиент | Поля ответа, которые читает клиент |
| --- | --- | --- | --- |
| `node_info` | coordinator (health), worker (свой `node_id`), `setupChannels`, `dev-stand.ts` (проверка `chain_hash`) | нет | `version`, `pubkey`, `addresses`, `chain_hash`, `tlc_fee_proportional_millionths`, `channel_count`, `peers_count` |
| `connect_peer` | `setupChannels` | `address`, `pubkey`, `save` (что задано) | ответ пуст (`null`), не читается |
| `list_peers` | `setupChannels`, coordinator (network) | нет | `peers[].pubkey`, `peers[].address` |
| `open_channel` | `setupChannels` | `pubkey`, `funding_amount`, необязательно `public`, `tlc_expiry_delta`, `tlc_min_value`, `tlc_fee_proportional_millionths` | `temporary_channel_id` |
| `accept_channel` | никто (`setupChannels` его не зовёт) | `temporary_channel_id`, `funding_amount`, необязательно `tlc_fee_proportional_millionths` | `channel_id` |
| `list_channels` | `setupChannels`, coordinator (network, health, `balances`) | необязательно `pubkey`, `include_closed`, `only_pending`; без аргументов уходит `[{}]` | у каждого канала: `channel_id`, `pubkey`, `is_public`, `enabled`, `channel_outpoint`, `state.state_name`, `local_balance`, `remote_balance`, `offered_tlc_balance`, `received_tlc_balance`, `tlc_fee_proportional_millionths` |
| `update_channel` | вручную; `setupChannels` лишь советует | `channel_id`, необязательно `enabled`, `tlc_expiry_delta`, `tlc_minimum_value`, `tlc_fee_proportional_millionths` | ответ пуст, не читается |
| `new_invoice` | worker | `amount`, `currency`, необязательно `description`, `payment_preimage`, `hash_algorithm`, `expiry` (секунды) | `invoice_address`, `invoice.currency`, `invoice.amount`, `invoice.signature` (только наличие), `invoice.data.payment_hash`, `.timestamp`, `.attrs` |
| `parse_invoice` | coordinator (`check` перед оплатой) | `invoice` | то же, что в `new_invoice`, без `invoice_address` (клиент подставляет разобранную строку) |
| `send_payment` | coordinator (артист-агент) | `invoice`, `max_fee_amount`, необязательно `max_fee_rate`, `timeout` (секунды) | `payment_hash`, `status`, `payment_preimage`, `fee`, `failed_error`, `created_at`, `last_updated_at` |
| `get_payment` | coordinator (`check`, опрос) | `payment_hash` | те же поля, что у `send_payment` |

Комиссия платежа: нода платит не больше `min(max_fee_amount, ceil(сумма × max_fee_rate / 1000))`. Coordinator шлёт оба
предела (`feeLimits`): `max_fee_amount` из настройки, `max_fee_rate` не ниже 50 промилле.
`send_payment` и `get_payment` отвечают одной формой, декодер общий (`decodePayment`).

## Состояния, на которые опирается код

Платёж (`status`): `Created`, `Inflight`, `Success`, `Failed`; другой статус — `FnnShapeError`.

| Статус | Что делает coordinator (`payments.ts`) |
| --- | --- |
| нет сессии (`get_payment` вернул ошибку -32000) | считается «сессии нет», платёж отправляется |
| `Failed` | текст `failed_error` в лог, попытка кадра отказана; при повторе той же попытки платится заново |
| `Created`, `Inflight` | ждёт, опрос с паузой; предупреждение в лог по истечении порога, исходом не считается |
| `Success` | `paidPreimage`: берёт `payment_preimage`; `Success` без него — `FnnShapeError`; ключ кадра не попадает в тексты ошибок |

Канал: код сравнивает `state.state_name` через `isChannelReady` (без учёта регистра и подчёркиваний с `channelready`).
Готов — `ChannelReady`; `Closed` исключается из «ждущих» каналов в `setupChannels`; всё остальное считается
«в процессе». В фикстурах встречаются `NegotiatingFunding`, `ChannelReady`, `Closed`; `state_flags` у первого и
последнего — строка (у `Closed` — причина), у `ChannelReady` поля нет; клиент его не читает.

## Ошибки

| Случай | Класс | Поля |
| --- | --- | --- |
| объект `error` в ответе JSON-RPC | `FnnRpcError` | `code`, `data`; текст `fnn rpc error <code>: <message>`; код не число — 0 |
| HTTP статус не 200 | `FnnHttpError` | `status` |
| тело не JSON, `id` не наш, нет ни `result`, ни `error` | `FnnBadBodyError` | |
| нет ответа за `timeout_ms` | `FnnTimeoutError` | `timeout_ms` |
| соединения не вышло (отказ, DNS, сброс) | `FnnNetworkError` | |
| JSON верный, форма ответа не та (поле, статус, валюта, hex неверной длины) | `FnnShapeError` (повтор атрибута — `FnnDuplicateAttrError`) | путь поля в тексте |
| число в ответе выше 2^53; в запросе — не целое, отрицательное или выше 2^53 | `FnnRangeError` | |
| отмена снаружи | причина сигнала как есть | |

Все классы наследуют `FnnError`; различать по `instanceof`. Тексты не содержат параметров запроса и тел ответов, кроме
двух: `FnnRpcError` несёт `message` ноды как есть (в записанных — `Hash256(…)` платежа или временного канала),
`FnnRangeError` — само число.
Живые ошибки нод в записях — всегда код `-32000`, различаются только текстом `message`. Записаны: слишком малый
`funding_amount` для `open_channel` (минимум 100 CKB, `CHANNEL_MIN_FUNDING_SHANNONS`), неизвестная сессия платежа в
`get_payment`, неизвестный временный канал в `accept_channel`; у `send_payment` — повтор по тому же хэшу («Payment
session already exists») и провал маршрута («Failed to build route»: «no path found», «Insufficient balance»). После
провала маршрута сессия у ноды всё же есть: `get_payment` по этому хэшу отвечает `Failed` с тем же текстом в
`failed_error`. Coordinator ошибку `send_payment` исходом не считает: исход берёт из `get_payment` (сессии нет
`SEND_GRACE_MS` = 30 с — отказ).
Код сопоставляет текст ровно в одном месте: `setupChannels` при `open_channel` повторяет вызов один раз, если сообщение
содержит `feature not found` (пир уже в списке, но ещё без Init). Coordinator решает по **коду**: `-32000` от
`get_payment` — «сессии нет», от `parse_invoice` — вина инвойса (как и `FnnRangeError`, `FnnDuplicateAttrError`).

## Расхождения с SPEC 2.3 и что не проверено

Расхождения:
- SPEC называет поля `node_id` и «адреса» у `node_info`; на проводе поле `pubkey` (без `0x`), `addresses` в живых ответах
  пуст. Клиент переименовывает в `node_id`.
- SPEC: `connect_peer` ещё Hub ↔ публичная нода Pudge; `setupChannels` соединяет только Artist→Hub и Hub→Wi.
- SPEC «Кто вызывает»: `list_peers` — health, `list_channels` — Pause и ребаланс, `send_payment` — ребаланс. В коде
  health зовёт `node_info` и `list_channels`, Pause к ноде не ходит, файла `scripts/rebalance.ts` нет.
- SPEC: `new_invoice` возвращает `invoice` и `payment_hash`; на проводе верхнего `payment_hash` нет, он в
  `invoice.data.payment_hash`; строка инвойса — верхнее `invoice_address`, а `invoice` — разобранный объект.
- SPEC: `send_payment` с `{invoice, max_fee_amount}`; клиент умеет ещё `max_fee_rate` и `timeout`, coordinator шлёт
  `max_fee_rate` всегда (без него действует предел 0,5%, а Hub берёт 5%).
- SPEC: `funding tx` в `list_channels`; на проводе `channel_outpoint`, хэш транзакции клиент выделяет сам.
- SPEC: `accept_channel` «только если нода не принимает канал сама»; код его не вызывает вовсе.
- В SPEC нет `abandon_channel`; его ответ записан в `fixtures/live/extra/`, типизированного метода нет.
- Комментарий в `isChannelReady` ждёт `ChannelReady` «в stage 2»; в живых фикстурах он уже есть.

Не проверено или не покрыто:
- `accept_channel`: есть только живая ошибка; успешного ответа в записях нет (нода принимает канал сама).
- `open_channel`: в живой фикстуре успех на 100 CKB; параметры `public`, `tlc_expiry_delta`, `tlc_min_value` код не
  шлёт, в записях их нет. Комиссию Hub (50000) на `open_channel` фикстура не показывает; `update_channel` записан с этим
  значением.
- `connect_peer` записан только с `address`, `list_channels` — без `pubkey`: `pubkey` и `save` в записях нет.
- Каналы в состояниях, кроме трёх названных, живой записи не имеют; закрытие канала через RPC клиентом не покрыто.
- Поля, которые нода шлёт, а клиент не читает: `is_acceptor`, `is_one_way`, `pending_tlcs`, `created_at` канала,
  `custom_records`, `features`, `udt_cfg_infos`, `default_funding_lock_script` и другие; их формат не контракт.
- Всё относится к `v0.10.1`; `v0.11.0-rc*` намеренно не используется (SPEC §2.2).
