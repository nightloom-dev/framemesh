# coordinator: L1, реализация (framemesh-hez.10)

Код по правилам пробы ([coordinator-l1.md](coordinator-l1.md), [coordinator-l1-stake.md](coordinator-l1-stake.md)); SPEC 7.1-7.3, AC-13, AC-14.
Фаза A: код и unit-тесты на фейке, живых транзакций нет.

## Раскладка (`apps/coordinator/src/l1/`)

| Файл | Что |
| --- | --- |
| `client.ts` | порт `L1Client` (только нужные вызовы), `guardNetwork`, `watchTx`, константы: genesis Pudge (из `@framemesh/fnn`), `FEE_RATE = 1000n` |
| `ccc-client.ts` | единственный импорт `@ckb-ccc/ccc` (1.3.9, ADR-0004); `main.ts` грузит его `import()` только при включённом L1 |
| `reputation.ts` | data ячейки, `buildAnchorJob` (счётчики и receipt из истории джоба), `merkleRoot` из `@framemesh/protocol` |
| `anchor-queue.ts` | очередь anchor и файл состояния |
| `stake.ts`, `register-cli.ts` | Stake Cell, замок запуска; `apps/coordinator/scripts/register-workers.ts` только вызывает `main`; `npm run register-workers` ждёт переходника `scripts/register-workers.ts` (папка закрыта воркеру, как у `setup-channels`): `import '../apps/coordinator/scripts/register-workers.ts';` |
| `fake-l1.ts` | фейк цепи для тестов (прод не импортирует, INV-9) |

HTTP: `POST /api/jobs/:id/anchor` (`server.ts`), `GET /api/jobs/:id` отдаёт `anchor` после первого anchor. Коды: 404 нет джоба, 409 джоб ещё
не `done|failed|cancelled` или у него ещё платится/проверяется кадр (`engine.settling`, решение лида: отменённый и упавший джоб anchor-им,
когда в полёте ничего нет, иначе receipt неполный навсегда), 429 лимит (корзина `anchor:<клиент>`, `Retry-After: 60`, как у `rogue`),
503 `L1 is not configured` или остановка, 502 цепь не приняла anchor (повтор возможен), 200 `{tx_hash}`.

## Настройка (`config.ts`, `loadL1Config`)

L1 включается ключом `COORDINATOR_CKB_KEY_FILE` (путь, не значение; абсолютный; файл — 64 hex, читается при первой записи).
Без него coordinator стартует как раньше. Остальное: `L1_STATE_DIR` (обязателен при ключе, писаемый), `CKB_RPC_URL` (по умолчанию
`https://testnet.ckb.dev/`; https, http только для localhost; транспорт HTTP: WebSocket ccc держит процесс), `STAKE_CKB` (200, не меньше 143), `L1_POLL_LIMIT_MS` (300000),
`L1_POLL_INTERVAL_MS` (1000). В compose ключ приходит как `COORDINATOR_CKB_KEY_FILE_HOST` (путь на хосте, монтируется `ro`
в `/run/secrets/ckb-coordinator.key`; пусто = `/dev/null` и L1 выключен), состояние в томе `l1`. Файл на хосте должен читаться uid 10001.

## Правила (что реализовано, по ревью пробы)

- Сеть: перед любой записью, чтением ключа и сборкой сверяется genesis Pudge; чужая цепь = ошибка до чтения ключа. `createCccL1` отдаёт
  только клиента под `guardNetwork`, обойти его нельзя.
- Ставка 1000 везде. Хэш берётся с подписанной транзакции (`signTransaction`, потом `hash()`: cell dep добавляются при подготовке,
  значит хэш считаем после неё), сохраняется на диск до `send`; хэш из ответа `send` сверяется, расхождение в лог и тоже в список.
- Следующий anchor строится только после `committed` последнего (`settleLast`); опрос `getTransactionNoCache` с пределом;
  `undefined` дольше предела = выпала: `cache.clear()`, читаем ячейку заново, собираем снова (до 3 попыток).
- Идемпотентность: в начале каждой попытки смотрим собственные записанные хэши джоба (`hashes`); любой `committed` = джоб уже в ячейке
  (закоммитился поздно, или пока мы лежали, или после отказа очереди, даже если сверху уже лёг anchor другого джоба): пишем этот хэш и
  ничего не шлём. Только потом читаем ячейку; receipt с этим `job_id` без закоммиченного хэша (состояние потеряно) = ошибка, не прибавка.
  Счётчики = ячейка, прочитанная сейчас, плюс джоб один раз. Ошибка отправки: узел мог принять транзакцию, поэтому «выпала» решает
  `watchTx` за весь предел, а не один опрос; недоступный узел при опросе не считается ответом «нет».
- Type ID и хэш создания пишутся на диск до `send`; без сохранённого id ищем Type ID ячейки под lock coordinator
  (`findCells`, `filter.script` = code hash Type ID, совпадение по префиксу); одна подошла = берём, несколько = ошибка, ноль = создаём.
- Stake: ищем по lock воркера без type с data, нужны `fnn_node_id` и capacity не меньше `STAKE_CKB`; ждём `committed` каждой ячейки до
  следующей; хэш отправки на диске, при старте ждём его; параллельный запуск закрыт `<state>.lock`.

## Решения, которых SPEC не даёт

- Файл `anchor-state.json` в `L1_STATE_DIR`: `{v, type_id, creating, last, jobs: {job_id: {status, hash, hashes}}}`, запись через
  `.tmp` и `rename`. Записи не удаляются (забытый джоб при повторе посчитался бы снова): ~150 байт на джоб. Один coordinator на каталог:
  `anchor-state.json.lock` с pid (`lockState`: мёртвый, пустой, битый или свой прошлый lock снимается; второй контейнер на том же томе замок не видит; замок и у `register-workers`). Файл `stake-state.json`: `{v, pending: {w: hash}}`.
- Data Reputation Cell: `{v:1, kind, workers:{w1,w2,w3:{verified,failed,cb_trips}}, receipt}`. Форма фиксирована: обычно ~350 байт,
  с каждым счётчиком 2^53 ~540. Предел `MAX_REPUTATION_BYTES = 1024` (ячейка 126 + 1024 = 1150 CKB), выше `encode` бросает. Capacity
  растёт вместе с data и платит ключ coordinator: на счету нужно с запасом сотни CKB. Короче data capacity не возвращает.
- `HASH_MISMATCH` (наша ошибка) ни в `verified`, ни в `failed`. `failed` = кадры с вердиктом не PASS (по событиям `frame_verified`),
  счётчик воркера берётся по воркеру последнего `frame_encrypted` кадра (оплаченная попытка), а не по `frame_assigned`. `merkle_root` — по оплаченным кадрам в порядке `frame_paid`, хэш
  оплаченной попытки (последний `frame_encrypted` кадра).
- `POST anchor` отвечает после отправки, но перед ней ждёт предыдущий anchor и, при выпавшей транзакции, пересборку. Предел опроса L
  (`L1_POLL_LIMIT_MS`) действует на каждое ожидание отдельно: на фейковых часах ответ пришёл через 2,3 L, очередь освободилась через 3,5 L;
  худший конечный случай по коду 5-6 L до ответа и 7-8 L удержания очереди; пока транзакция `pending`, предела нет.
  Если первую транзакцию выбросило и ушла вторая, `tx_hash` из первого ответа мёртв: актуальный в `GET /api/jobs/:id` и в повторном `POST`.
- `proposed` в API показывается как `pending` (AnchorInfo знает два статуса).

## Открыто

- Транзакция `pending` вечно: очередь ждёт, предела нет.
- `POST` ждёт, не 202 с опросом. Незавершённый платёж держит 409 («still settling»).
- Старый файл состояния, восстановленный из копии, не поддерживается: джоб с receipt в ячейке без своего `committed` хэша даёт ошибку (502), руками.
- Две Reputation Cell после позднего коммита создания: ошибка «несколько Type ID ячеек», разбирать руками.
- Что node отдаёт `rejected` без тела — вывод из устройства узла, вживую проверен только `unknown`. `ErrorClient*` по `instanceof` не используются.
- `/dev/null` как файл ключа при read-only root проверен только `docker compose config`.
- Живой прогон не сделан (ниже).

## Живой прогон на стенде (команды; исполняет лид)

Нужны: файл ключа coordinator (0600, вне репо, на счету с запасом: 3 x 200 CKB стейков, ячейка ~500, комиссии), `workers.json` вида
`{"w1":{"address":"ckt1...","hw_profile":"..."},"w2":{...},"w3":{...}}` с публичными адресами воркеров, `network.json` стенда.

```
export COORDINATOR_CKB_KEY_FILE=<путь> L1_STATE_DIR=<каталог> WORKERS_FILE=<workers.json> NETWORK_JSON=<network.json>
node apps/coordinator/scripts/register-workers.ts   # w1..w3: created; запуск ещё раз: exists x3, транзакций нет
# coordinator с теми же COORDINATOR_CKB_KEY_FILE и L1_STATE_DIR; завершить джоб (done), затем
curl -s -X POST http://127.0.0.1:8080/api/jobs/<job_id>/anchor      # {"tx_hash": ...}; повтор даёт тот же
curl -s http://127.0.0.1:8080/api/jobs/<job_id>                     # anchor.status: pending, затем committed
```

Проверка: транзакция по `explorer_tx_url` из `/api/network` (Pudge explorer), data выхода с Type ID = JSON с `receipt.job_id`; три Stake
Cell под lock воркеров видны на explorer. Перезапустить coordinator: тот же `tx_hash`, второй cell не создан.
