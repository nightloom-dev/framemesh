# coordinator: L1, Stake Cell (ccc)

Продолжение [coordinator-l1.md](coordinator-l1.md): проба на Pudge, 14.12.2026, SPEC 7.1.

```js
const tx = ccc.Transaction.from({ outputs: [{ lock: workerLock }], outputsData: [ccc.hexFrom(data)] });
tx.outputs[0].capacity = ccc.fixedPointFrom(String(STAKE_CKB));
await tx.completeFeeBy(treasury, 1000);
```

- data `{fnn_node_id, hw_profile}` (82 Б): минимум capacity 143 CKB (61 + data); взяли 200 CKB; комиссия 546 shannon; новому клиенту видна через ≈ 17 с.
- Создавать может любой плательщик, подпись владельца не нужна. Потратить — только ключ воркера. Ключ ноды не трогали: ячейку держал одноразовый ключ,
  записанный в файл 0600 в каталоге инструментов (вне репо) и удалённый в конце пробы. Трата обратно в казну:
  `ccc.Transaction.from({inputs:[{previousOutput: cell.outPoint}], outputs:[{lock: treasuryLock, capacity: cell.cellOutput.capacity}], outputsData:["0x"]})`
  и `tx.completeFeeChangeToOutput(workerSigner, 0, 1000)` (комиссия 355 из выхода).
- Проверка «уже есть» (7.1): искать по lock воркера И по data — на адресе ноды лежат пустые ячейки Fiber.
  ```js
  client.findCells({ script: workerLock, scriptType: "lock", scriptSearchMode: "exact", withData: true,
    filter: { scriptLenRange: [0, 1], outputDataLenRange: [1, 65536] } }) // без type, data не пуста; JSON.fnn_node_id совпадает
  ```
  Требовать ещё `capacity >= STAKE_CKB`: любой может создать ячейку-двойник под lock воркера.
- Pending-ячейку новый клиент не видит. Падение скрипта при pending-транзакции стейка оставляет окно: повторный запуск создаст дубль. Сохранять
  хэш отправки на диск и до проверки ждать его `committed` (правило очереди из п. 4 основного файла); параллельно скрипт не запускать.
