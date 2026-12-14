# Модуль worker

- Владелец: unwinned (см. OWNERS)
- Пути: apps/worker/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0003, ADR-0005

## Назначение

Рендер-воркер: держит WebSocket к coordinator (`/ws/worker`), на каждый `assign` рендерит кадр, шифрует его ключом, который одновременно `payment_preimage` инвойса на своей ноде, загружает blob и сообщает `frame_ready` (SPEC §4.2, §4.3, §6.3). Рендер за интерфейсом `Renderer`; настоящий — раннер Blender (`src/blender.ts`), подробности в `docs/modules/worker-blender.md`.

## Публичный API

- `createWorker(options)` → `{ start(), stop(), whenIdle() }`. Опции: `worker`, `token`, `coordinatorUrl` (HTTP-база, ws-адрес выводится), `fnn` (`Fnn` своей ноды), `renderer`, `price`, `WebSocket?` (конструктор, по умолчанию глобальный), `fetch?`, `log?`, `backoff?` (`{initial, max}`, 1000/30000 мс).
- `loadConfig(env?)` → `WorkerConfig`: единственное место чтения окружения.
- `Renderer { render(req, signal): Promise<Uint8Array> }`, `fakeRenderer` (градиент нужного размера), `RenderRequest`.
- `src/main.ts`: `node src/main.ts`; запускается только при `import.meta.main`, при импорте не делает ничего. Подключён Blender (`createBlenderRenderer`); `fakeRenderer` остался для тестов.

## Переменные окружения

| Переменная | Смысл |
| --- | --- |
| `WORKER_ID` | `w1`, `w2` или `w3` |
| `WORKER_TOKEN` | токен этого воркера (один из `WORKER_TOKENS` coordinator) |
| `COORDINATOR_URL` | HTTP-адрес coordinator (общая с web переменная) |
| `FNN_<ID>_RPC` | RPC своей ноды: `FNN_W1_RPC` для `w1` и т. д. |
| `PRICE_PER_FRAME_SHANNONS` | цена кадра, если в `assign` нет своей |
| `BLENDER_BIN` | путь к Blender 4.5.17 (обязательна; не исполняемый файл — ошибка старта с именем переменной) |
| `SCENES_DIR` | каталог демо-сцен, по умолчанию `/opt/framemesh/scenes` |

Нет переменной или значение неверно — `loadConfig` бросает ошибку с именем переменной, без значения.

## Порядок шагов кадра

1. `assign` → рендер (`Renderer`) → PNG.
2. Свежие `preimage = randomBytes(32)` и `nonce = randomBytes(12)` на каждую попытку (нода отвергает повтор `payment_hash`); `encryptFrame` с `aad = encodeAad(job_id, k, node_id)`.
3. `new_invoice({amount, currency: 'Fibt', payment_preimage, hash_algorithm: 'sha256', description: invoiceDescription(job_id, k)})`. Срок жизни не задаём: SPEC его не называет.
4. `PUT /api/frames/:job/:k` с `Authorization: Bearer`, тело `ct‖tag`; ответ не 2xx — ошибка.
5. Только после успешного ответа PUT: `frame_ready {job_id, k, nonce, aad, invoice}`.

Любая ошибка — один `frame_error`, текст очищен от ключа; ошибка шага инвойса — фиксированный текст `invoice failed: <код или имя ошибки>`, текст ноды не передаётся ни в `frame_error`, ни в лог. `assign`, который нельзя рендерить безопасно (нет node id; сцена вне контракта; не целые spp/seed; seed вне 0…2^31−1; разрешение больше `MAX_FRAME_PIXELS`; `price` не целое положительное), получает `frame_error` без рендера и загрузки. `cancel` по текущему `job_id` прерывает кадр: после него по кадру ничего не отправляется. Обрыв соединения тоже прерывает кадр (coordinator ставит его в очередь заново); переподключение — с растущей паузой до `max` и новым `hello`. Второй `assign` при занятом воркере — `frame_error` для нового, текущий кадр идёт дальше. Цена: поле `price` из `assign`, если есть, иначе конфигурация.

Ключ кадра не попадает в логи, ошибки и `frame_error` (тест собирает всё залогированное и ищет ключ в обоих регистрах, с `0x` и без).

## Rogue (SPEC §5.4)

`rogue {mode}` запоминается до следующего `rogue` и сбрасывается при закрытии сокета и в `stop()` (coordinator присылает режим заново после `hello`); читается один раз в начале кадра (`runFrame`): `rogue` посреди рендера этот кадр не меняет, действует со следующего; кадр делает одна функция `produceFrame` (`src/rogue.ts`). `garbage` — шумовой PNG; `upscale` — рендер в 1/3 разрешения по каждой оси (константа `UPSCALE_FACTOR`, 384×216 → 128×72) при 4 spp и бикубический (Catmull-Rom) апскейл; `wrong_key` — честный PNG, зашифрованный случайным ключом, а инвойс создан на другой preimage. Шифрование — `sealFrame` (`rogue.ts`), её же берут тесты. Тесты `rogue.test.ts` гоняют `verifyFrame` по векторам протокола: `wrong_key` → `GCM_AUTH_FAIL`, `garbage` (валидный PNG нужного размера) → `SSIM_FAIL`, `upscale` → `TILE_FAIL`; живой чит (настоящий рендер 4 spp) — в `blender.live.test.ts`, шесть случаев, ни один не PASS. Сброс режима после срабатывания CB делает coordinator сообщением `rogue {mode: null}`.

## Что подменено в этой задаче

Рендер в тестах — `fakeRenderer` (в проде — Blender, см. `worker-blender.md`); WebSocket-сервер не поднимается, в тестах поддельный сокет; нода — `FakeFnn`. Тест против настоящего WS-сервера придёт с задачей coordinator.

## Допущения для лида

- `frame_ready` несёт `render_ms` (рендер) и `encrypt_ms` (шифрование): целые мс по `performance.now()`, не меньше 1; `render_ms` — от начала до конца выпуска кадра (для загруженной сцены с её скачиванием и очисткой папки джоба) (0 в метриках значит «нет замера»; verify-e2e AC-17 требует `render_ms > 0`).
- Инвойс создаётся до загрузки (порядок из карточки): при сбое загрузки остаётся неоплаченный инвойс с неповторяющимся hash, это безвредно.
- Инвойс, начатый до `cancel`/обрыва, на ноде остаётся; отменить его нечем, и он не уходит coordinator.
- Сумма — `number` (тип `NewInvoiceReq.amount` — `Shannons`), не bigint.
- `PUT` идёт без `?h=`: параметр контракт определяет только для `GET`.

Одиночный рендер для coordinator (ADR-0006): [worker-render-cli.md](worker-render-cli.md).

Замеры Blender 4.5.17 (команда, autoexec, время, долгоживущий процесс): `docs/modules/worker-blender.md`, раздел «Проба».
