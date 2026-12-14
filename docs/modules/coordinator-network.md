# coordinator — network, health, balances (framemesh-920.24, часть A)

Живое чтение пяти нод Fiber. Файлы: `apps/coordinator/src/network.ts` (читатель `createNetworkReader`), `balances.ts` (события `balances`), подключение — `server.ts` (опция `fiber`) и `main.ts`. Читатель берёт пять клиентов `Fnn`, файл сети и часы, поэтому тесты идут на `FakeFnn` и фейковых таймерах. Без опции `fiber` обе маршрута отвечают 404.

## Маршруты (публичные, GET, без параметров запроса)

`GET /api/network` → `NetworkInfo`. Из файла `NETWORK_JSON`: роли и id нод, id канала, направление, funding tx, `fee_ppm`, шаблон ссылки Explorer. Вживую: `local_balance`, `remote_balance`, `capacity` (сумма четырёх балансов ноды, как пишет скрипт каналов) и `ready` — из `list_channels` открывающей ноды (artist и hub); `hub_peers` — из `list_peers` хаба. Копии этих полей в файле — снимок на момент настройки и никогда не отдаются. Канал, которого нода не показывает: `ready: false`, три числа 0. Не ответила нужная нода — 503 `{"error":"node unreachable"}`, устаревших чисел нет. `fee_ppm` тоже живой (из того же `list_channels`, комиссию меняют `update_channel`); значение файла — только для канала, которого нода не показывает.

`GET /api/health` → `HealthResponse`, 200 при всех `ok`, иначе 503 с тем же телом. Сбой самого чтения — 503 `{"error":"health unavailable"}`.

## Проверки health (фиксированные имена)

- `node_artist`, `node_hub`, `node_w1`, `node_w2`, `node_w3` — отвечает `node_info`.
- `channel_artist_hub`, `channel_hub_w1`, `channel_hub_w2`, `channel_hub_w3` — канал из файла есть у открывающей ноды и `ChannelReady` (`isChannelReady`).
- `balance_artist_hub` — свободный `local_balance` Artist не ниже `ARTIST_MIN_BALANCE_SHANNONS`; `balance_hub_w1..w3` — `local_balance` Hub в канале к воркеру не ниже `HUB_WORKER_MIN_BALANCE_SHANNONS`. Баланс, который нельзя оценить (нода не ответила, канала нет или он не готов), — `ok: false`, `detail` = `unknown`. Падение ноды даёт сбой её `node_*`, её `channel_*` и зависимых `balance_*`, больше ничего.
- `worker_w1..w3` — сокет воркера подключён к coordinator.
- `blender` — файл `BLENDER_BIN` существует, обычный и исполняемый; процесс не запускается.

`detail` — короткий фиксированный текст по виду сбоя («node did not answer», «channel not found on the node», «channel is not ready», «balance below the minimum», «worker is not connected», «blender binary is missing or not executable»). Текст ошибки ноды, адрес, id и путь не попадают ни в тело, ни в лог. Лог при сбое: `health failing: <имена проверок>`; при 503 network — `network read failed`; строка пишется один раз на вычисление, а не на запрос из кэша.

## Кэш и таймауты

Вызовы нод идут параллельно. Клиенты health и network создаются в `main.ts` отдельно от клиента платёжного агента с `timeout_ms` = 3000 (`NODE_TIMEOUT_MS`), поэтому зависшая нода не держит ответ дольше 3 с. Одно вычисление за раз, общее для параллельных запросов; ответ network кэшируется на 2 с (`CACHE_MS`), health на 5 с (`HEALTH_CACHE_MS`), по времени `clock`. Кэшируется и сбой на тот же срок: пока нода лежит, запросы к `/api/network` не превращаются в вызовы нод (хаб стоит на пути платежей). Проверка `worker_*` входит в кэш health.

## Окружение

Новые обязательные: `FNN_HUB_RPC`, `FNN_W1_RPC`, `FNN_W2_RPC`, `FNN_W3_RPC` (рядом с `FNN_ARTIST_RPC`, те же правила: http(s) URL, ошибка называет переменную). `NETWORK_JSON` теперь проверяется `assertNetworkInfo` целиком (файл как пишет `npm run setup-channels`: id в нижнем регистре, четыре канала). Необязательные: `ARTIST_MIN_BALANCE_SHANNONS` (по умолчанию цена кадра × 24, целый джоб по умолчанию), `HUB_WORKER_MIN_BALANCE_SHANNONS` (по умолчанию цена кадра), `BLENDER_BIN` (по умолчанию `/opt/blender/blender`). Целое от 1.

## События `balances`

Тип `BalancesEvent`: `artist` — локальный баланс Artist в канале к Hub, `hub` — локальный баланс Hub, сумма по всем его готовым каналам, `workers` — локальный баланс воркера в канале Hub→Wi. Источник — **один** `list_channels` хаба: сторона собеседника — это `remote_balance` хаба, пять вызовов не нужны, а картина по четырём каналам согласована. Нет канала из файла или он не готов — чтение считается сбойным.

Публикуются в поток джоба через `publish` ядра: один раз при первом `running`, после каждого `frame_paid`, один раз при конечном состоянии (`done`, `failed`, `cancelled`). Не больше одного чтения на джоб. `frame_paid` во время чтения ставит ровно один повтор (флаг, очереди нет); конечное состояние во время чтения даёт ещё одно, последнее чтение. После последнего события ничего не публикуется; на остановке сервера (`close`) молчат все джобы и новых чтений нет (ждавший повтор отбрасывается). Сбой чтения — строка `balances read failed` в логе, событие пропущено, джоб, платежи и вердикты не затронуты. `resume` после паузы нового старта не даёт.
