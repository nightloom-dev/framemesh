# coordinator: L1 (ccc)

Проба `@ckb-ccc/ccc` 1.3.x на CKB Pudge, 14.12.2026, framemesh-f9q.9; подписант — ключ казны. Замеры; хэши, Type ID и адреса не пишем.
Код пробы — вне репо. Stake Cell: [coordinator-l1-stake.md](coordinator-l1-stake.md). Реализация: [coordinator-l1-impl.md](coordinator-l1-impl.md).

## 0. Клиент и подводные камни

- Клиент: `new ccc.ClientPublicTestnet()`; сеть закрепляет только genesis: `(await client.getHeaderByNumber(0n)).hash === "0x10639e08…9606"`
  (`addressPrefix` — константа `"ckt"`, проверка бесполезна); иначе abort. Подписант: `new ccc.SignerCkbPrivateKey(client, "0x" + hex)`.
- Клиент по умолчанию — WebSocket (`wss://testnet.ckb.dev/ws`) и держит процесс. Чисто выходят:
  `const o = ccc.ClientPublicTestnet.open(); const client = o.value; … await o.dispose()` или `new ClientPublicTestnet({ url: "https://testnet.ckb.dev/" })`;
  скриптам хватает `process.exit(0)`.
- Суммы — `bigint` в shannon (1 CKB = 1e8): `ccc.fixedPointFrom("200")`, `fixedPointToString`. Data ячейки — hex: `ccc.hexFrom(ccc.bytesFrom(json, "utf8"))`;
  читать: `Buffer.from(ccc.bytesFrom(cell.outputData)).toString()`.
- Комиссия: `tx.completeFeeBy(signer, 1000)` — shannon на 1000 байт; минимум сети 1000. Без явной ставки берётся `client.getFeeRate()` (сейчас 20000).
  Недобор: `PoolRejectedTransactionByMinFeeRate: The min fee rate is 1000 shannons/KW, requiring a transaction fee of at least 793 shannons, but the fee provided is only 80`.
  Вывод из правила RBF (не тест): второй anchor после рестарта по ставке 20000 тихо заменит pending-первый, и отданный API `tx_hash` не закоммитится.
  Для hez.10: везде фиксировать ставку 1000.
- Ошибки: `ccc.ErrorClientRBFRejected` (`currentFee`, `leastFee`; в сборке `vn`) для RBF и `ccc.ErrorClientBase` (`R`; `code`, `data`) для остальных отказов
  пула, сообщение `Client request error <Тип>: …`; `instanceof` работает (по исходникам; в пробе `instanceof` проверен только на не-RBF).
  Префиксы: `PoolRejectedRBF`, `PoolRejectedMalformedTransaction`, `PoolRejectedTransactionByMinFeeRate`.
- Кэш клиента: клиент помнит свои отправленные транзакции; пока pending, тот же экземпляр видит её новые ячейки и считает потраченные недоступными,
  новый экземпляр — только индексатор. «Нашёл ячейку» ≠ «закоммичено».

## 1. Ячейка с data и Type ID

```js
const { tx, id, index } = await ccc.typeId.createTypeId({ signer, data: ccc.bytesFrom(JSON.stringify(obj), "utf8") });
await tx.completeFeeBy(signer, 1000); // только добавляет входы и сдачу
const hash = await signer.sendTransaction(tx);
```

- `createTypeId` сам берёт первый вход (`completeInputsAtLeastOne`) и считает `id = ccc.hashTypeId(inputs[0], outputIndex)`; script
  `{codeHash, hashType: "type", args: id}` из `client.getKnownScript(ccc.KnownScript.TypeId)`; cell dep не нужен. Lock — адрес подписанта (`receiver` меняет).
  `id` известен до отправки.
- Capacity — минимум сама: 126 + len(data) CKB (8 + lock 53 + type 65): 200 Б → 326, 1000 Б → 1126 CKB.
- Комиссия (1 вход, 2 выхода): 749 shannon (200 Б), 1549 (1000 Б). От отправки до блока 7.6–27.6 с, медиана ≈ 20 с (по меткам времени цепи).

## 2. Поиск по Type ID

```js
const ts = ccc.Script.from({ ...(await client.getKnownScript(ccc.KnownScript.TypeId)), args: id }); // codeHash, hashType
const cell = await client.findSingletonCellByType(ts); // Cell | undefined: outPoint, cellOutput.capacity, outputData
```

- После рестарта хватает Type ID. Индексатор отдаёт ячейку после коммита (в пределах секунды); pending-ячейку новый клиент не видит,
  `getCellLive` → `undefined`, тот же клиент (кэш) — находит.
- Ячейку, потраченную pending-транзакцией, новый клиент ещё находит, тот же — нет.

## 3. Пересоздание (anchor)

```js
const { tx } = await ccc.typeId.transferTypeId({ client, id, receiver: cell.cellOutput.lock, data: () => newBytes });
await tx.completeFeeBy(signer, 1000); // входы под комиссию и рост capacity — из других ячеек подписанта
```

- Тот же Type ID, вход — старая ячейка, выход — новая. Тот же размер: capacity прежняя, комиссия 793 (2 входа), 8–28 с.
- Data длиннее оплаченного: ccc сама поднимает capacity до минимума (200 → 1000 Б: 326 → 1126 CKB), недостающее добирает `completeFeeBy`; комиссия 1593. Ошибки нет.
- Data короче: capacity остаётся (1126 при 200 Б), сама ничего не возвращает. Capacity ниже минимума до `completeFeeBy` ccc поднимает до минимума, остаток
  уходит в сдачу (проба: 200 → 326; реальная транзакция 1126 → 326, ~800 CKB сдачей, закоммичена). Ниже минимума после `completeFeeBy`:
  `PoolRejectedMalformedTransaction: Malformed Overflow transaction` (выходы больше входов).
- SPEC 7.2 «capacity не растёт» не держится, пока растут счётчики по воркерам: data длиннее — capacity растёт, казна доплачивает.

## 4. Очередь anchor

- Тот же клиент, второй anchor сразу после первого: ccc берёт pending-выход из кэша, мемпул принимает цепочку, обе коммитятся. Только в живом процессе.
- Новый клиент (рестарт), второй anchor до коммита первого: `Client request error PoolRejectedRBF: RBF rejected: Tx's current fee is 793, expect it to >= 1982 to replace old txs`.
- Статусы `unknown` и `rejected` через ccc не приходят: узел отдаёт их без тела транзакции, трансформер ccc возвращает `undefined` (исходники; сырой
  `get_transaction` на неизвестный хэш — `transaction: null, status: "unknown"` по ревью; ccc на случайный хэш — `undefined`, проверено). `getTransaction` тогда отвечает из кэша
  клиента-отправителя: вечно `sent`/последний `pending`, выход выпавшей транзакции остаётся «живым». `reason` на практике не приходит.
  `waitTransaction` на таком хэше крутится до таймаута и бросает `ErrorClientWaitTransactionTimeout`.
- Правило очереди (hez.10): хранить хэш последней отправки; следующий anchor строить только после `committed`; опрашивать `client.getTransactionNoCache(hash)`
  с пределом (5 мин); `undefined` дольше предела = транзакция выпала: `client.cache.clear()` (или новый клиент), `findSingletonCellByType`, anchor заново.
  После рестарта сначала так же дождаться хэша последней отправки (хранить на диске).
- Две Reputation Cell: `id` известен до отправки — сохранить его и хэш на диск ДО `sendTransaction`; при старте без id искать ячейку с Type ID под lock coordinator.
- Статусы реально видны: `pending` → `committed` (`proposed` не поймано за ~15 транзакций, опрос 0.25–1 с). `sent` ставит кэш клиента.
