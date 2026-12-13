# SPEC: FrameMesh

> Сведённое ТЗ. Исходники — `docs/spec/sources/`: `TECH.md` (технический источник правды), `FRAMEMESH.md`
> (продукт, UX, скоуп), `QUALITY_BAR.md` (планка качества), `HACKATHON.md` (правила, справка по Fiber).
> `R-<n>` — источники расходятся, решение в `CONFLICTS.md`. «(допущение)» — решение, которого в
> источниках нет. Ссылка из карточки: `read: docs/spec/SPEC.md#4.3` (подраздел) или `#4.` (раздел целиком).

## 1. Продукт и рамки

### 1.1 Что делаем

FrameMesh — P2P-рендер-ферма Blender Cycles с оплатой каждого кадра через Fiber Network. Воркер шифрует
кадр ключом, который одновременно служит `payment_preimage` его инвойса. Художник получает ключ, только
оплатив инвойс, и проверяет кадр примерно за 20 мс. Жулик теряет доступ после первого плохого кадра,
художник — не больше цены одного кадра.

Для кого: инди-3D-художники, архвиз, моушн-дизайнеры на Blender с нерегулярными мелкими рендерами, в том
числе вне зоны Stripe; поставщики — владельцы простаивающих машин. Боль — депозиты и наценка коммерческих
ферм, отсутствие оплаты в волонтёрских сетях (SheepIt).

Почему Fiber: субцентовый платёж за кадр; preimage приходит плательщику приватно внутри канала, поэтому
годится как ключ (в публичной цепи его увидели бы все); комиссию хаба берёт протокол при форвардинге, хаб не
держит депозитов; на паузе остаток остаётся в канале художника.

### 1.2 Сроки и правила хакатона, влияющие на код

- Сдача — **18.12.2026 23:59 UTC**, без продлений. Код-фриз — **17.12 20:00 UTC**, дальше только багфиксы,
  прогон на чистом clone, видео и тексты.
- Нужен работающий user-facing продукт по публичному HTTPS URL; пропозал без демо не принимается.
- Что настоящее, а что симулировано — таблица §11, она же в `/guide` и README. Ноды пользовательской стороны
  на нашем сервере — симуляция.
- Общего публичного LSP нет: свои ноды `fnn` на своём сервере.
- Команды из README работают дословно на чистом `git clone`; главный флоу и важные отказы покрыты e2e.
- Простой код без лишних зависимостей; секретов в git нет, есть `.env.example`.
- Проект новый: проекты из Fiber Showcase — только референс. Код может быть приватным, но с доступом судьям.

### 1.3 Скоуп P0

1. Стенд на Pudge Testnet: 5 нод `fnn v0.10.1` (Artist, Hub, W1–W3) R-1, каналы Artist→Hub и Hub→Wi,
   комиссия Hub 5%, пиринг Hub с публичной нодой; 3 воркера с `blender -b --disable-autoexec` на CPU R-2.
2. Протокол кадра (§4) и верификатор (§5): AES-256-GCM, `new_invoice` с `payment_preimage`, мультихоп
   `send_payment`, проверка в artist-agent и в браузере, Circuit Breaker, 3 атаки, переназначение кадра.
3. CKB L1 (§7): Worker Stake Cell и anchor Reputation Cell через `@ckb-ccc/ccc` R-3.
4. Web Studio (§9): 3 сцены и загрузка `.blend`, панель нод и каналов, таймлайн, инспектор, атаки, Pause,
   финал (видео, ZIP, anchor), `/guide`, Replay.
5. Blender Add-on (§8.5).
6. Эксплуатация (§10): healthcheck, рестарты, очередь, rate limit, ребаланс, метрики, Replay.

Не делаем: GPU-воркеры, slashing и ончейн-владение репутацией, xUDT, CCH, Hosted LSP, WASM-нода, mainnet,
другие движки. Делают люди, агентам не планировать: видео, тексты README и бизнес-части, user validation,
квесты CKBoost, слепой прогон.

### 1.4 Термины

- **Artist, Hub, W1–W3** — ноды `fnn` стенда; на W2 включают атаки. **coordinator** — сервис, §3.2.
- **artist-agent** — часть coordinator, действует за художника через ноду Artist: проверяет инвойс, платит,
  выносит авторитетный вердикт.
- **эталон** — рендер кадра 128×72 при 4 spp; **тайл** — секретный кроп 64×64 в полном разрешении и качестве.
- **CB** — Circuit Breaker, бан воркера после проваленной проверки. **anchor** — запись receipt джоба на L1.
- **Replay** — записанный настоящий прогон, браузер проигрывает его с настоящей проверкой.

## 2. Fiber и CKB: что нужно знать

### 2.1 Каналы и ликвидность

- Канал — общее состояние двух нод. Открытие и закрытие — on-chain (медленно, финально), платежи — off-chain.
- Отправлять можно только со своей стороны канала; получать — если у контрагента есть ликвидность в твою
  сторону (inbound). Путь может существовать, а платёж — упасть из-за capacity в нужном направлении.
- Мультихоп: invoice → HTLC с таймлоком → получатель раскрывает preimage → он возвращается плательщику.
  Промежуточная нода берёт комиссию. Платёж видят только участники маршрута.
- У нас Artist тратит свою сторону канала к Hub, inbound воркеров даёт Hub; баланс Artist убывает — нужен
  ребаланс (§10.2).

### 2.2 Версия, сеть, клиент

- Только `fnn v0.10.1` (stable, 2026-11-13). `v0.11.0-rc*` с Hosted LSP не используем: RPC отличаются.
- Сеть — CKB Pudge Testnet, валюта инвойса `Fibt`, тестовые CKB — Pudge Faucet, Explorer —
  `https://pudge.explorer.nervos.org`.
- RPC `fnn` без авторизации, по умолчанию `127.0.0.1:8227`; наружу не публикуется (§3.3).
- Клиент — тонкий JSON-RPC на `fetch` в `packages/fnn` (место — допущение), без canary `@ckb-ccc/fiber`
  и `@fiber-pay/*`.
- Числа в RPC — hex-строки `0x…`, суммы в shannon (1 CKB = 10⁸ shannon); подтвердить в пробе M0.
- Поля сверены по README ветки `develop`, она может содержать изменения 0.11. До фиксации сверить на теге
  `v0.10.1`; реальные запросы и ответы — `docs/architecture/contracts/fnn-rpc.md` и фикстуры `packages/fnn`.

### 2.3 Используемые RPC

| RPC | Кто вызывает | Зачем и что берём |
| --- | --- | --- |
| `node_info` | coordinator, worker, scripts | `node_id`, адреса, версия |
| `connect_peer` | `setup-channels.ts` | Artist↔Hub, Hub↔Wi, Hub↔публичная нода Pudge |
| `list_peers` | health, `/api/network` | пиринг Hub с публичной нодой |
| `open_channel` | `setup-channels.ts` | Artist→Hub; Hub→Wi с `tlc_fee_proportional_millionths: 50000` (5%; по умолчанию 1000 = 0,1%) |
| `accept_channel` | `setup-channels.ts` | только если нода не принимает канал сама (проба) |
| `list_channels` | setup, health, network, Pause, ребаланс | `ChannelReady`, `local_balance`, `remote_balance`, `channel_id`, funding tx |
| `update_channel` | вручную или скриптом | сменить комиссию без переоткрытия |
| `new_invoice` | worker | `{amount, currency: "Fibt", payment_preimage, hash_algorithm: "sha256", description}` → `invoice`, `payment_hash` |
| `parse_invoice` | artist-agent | сумма, payee, алгоритм хэша, `payment_hash` |
| `send_payment` | artist-agent; ребаланс | `{invoice, max_fee_amount}` |
| `get_payment` | artist-agent | статус до `Success` или `Failed`; при `Success` — `payment_preimage` |

- `hash_algorithm: "sha256"` обязателен: по умолчанию `ckb_hash` (blake2b), его нет в WebCrypto.
- `max_fee_amount` должен покрывать комиссию Hub (5% суммы), иначе платёж не пройдёт.
- CKB RPC `get_transaction` — статус funding и anchor транзакций.

### 2.4 CKB L1 и `@ckb-ccc/ccc`

- Cell: capacity (CKB, она же плата за место), data, lock script (кто тратит), type script (правила).
  Type ID даёт ячейке постоянный идентификатор при пересоздании. Индексатор видит только подтверждённые ячейки.
- `@ckb-ccc/ccc` — ключи, сборка и подпись транзакций, сбор ячеек. Только в coordinator и
  `scripts/register-workers.ts`; в браузер не попадает, UI берёт `tx_hash` из API.

## 3. Архитектура

### 3.1 Стек

| Слой | Выбор |
| --- | --- |
| Платежи | `fnn v0.10.1`, CKB Pudge Testnet, тонкий JSON-RPC клиент |
| L1 | `@ckb-ccc/ccc` |
| Рендер | Blender 4.x (версия фиксируется в M0, один образ на всех), Cycles CPU, `blender -b --disable-autoexec` |
| Backend | Node 22 + TypeScript, Fastify + `ws` |
| Frontend | React + Vite + TS, WebCrypto, Canvas |
| Общий код | `packages/protocol`: типы, AES-GCM, SHA-256, PNG-декодер, SSIM, tile-check; один код в браузере и Node |
| Infra | Docker Compose на одном VPS, Caddy (HTTPS) |
| Монорепо, тесты | npm workspaces; vitest, Playwright, `scripts/verify-e2e.ts` (допущение) |
| Видео | `ffmpeg` в образе coordinator для `output.mp4` (допущение) |

### 3.2 Раскладка и компоненты

```
apps/web               Studio и /guide; независимая проверка кадров в браузере; Replay
apps/coordinator       HTTP и WS, очередь и lock, эталоны, диспетчер, artist-agent, CB, L1 anchor,
                       запись Replay и метрик, health, cron ребаланса
apps/worker            демон воркера ×3: рендер, шифрование, new_invoice на своей ноде, загрузка blob, атаки
packages/protocol      контракт и общий код: типы API и WS, blob, aad, crypto, верификатор
packages/fnn           клиент fnn RPC для coordinator, worker и скриптов (допущение, см. PHASE0)
addon/framemesh_addon.py
scenes/                демо-сцены .blend
infra/                 docker-compose.yml, конфиги fnn, Caddyfile, network.json
scripts/               setup-channels.ts, register-workers.ts, rebalance.ts, metrics.ts, verify-e2e.ts, export-replay.ts
e2e/                   Playwright
replays/               записи прогонов, не в git
```

Coordinator рендерит эталоны тем же образом Blender и в той же песочнице, что воркеры.

### 3.3 Топология

5 нод `fnn` во внутренних docker-сетях, RPC наружу не открывается.

```
Artist ──ch──▶ Hub ──ch──▶ W1 / W2 / W3
                 └── peer ── публичная нода Pudge Testnet
```

- Artist→Hub: средства художника. Hub→Wi: средства Hub, они же inbound воркера; канал открывает Hub с
  `tlc_fee_proportional_millionths: 50000`, позже комиссию меняет `update_channel`.
- Маршрут всегда Artist→Hub→Wi. Инвариант для UI и тестов: `Δartist = Δworker + hub_fee` до shannon.
- `scripts/setup-channels.ts`: `connect_peer`, `open_channel`, ждёт `ChannelReady`, пишет `node_id`,
  `channel_id` и funding tx в `infra/network.json` (оттуда — `/api/network`, UI, README). Повторный запуск
  не переоткрывает каналы (допущение).
- Суммы каналов, стейка и порогов — env (допущение). Ориентир: Artist→Hub ~1000 CKB, Hub→Wi ~300 CKB, кадр 0,15 CKB.
- Сети compose (допущение): наружу только Caddy (80/443) → `web`, `coordinator`. Ноды `fnn` и coordinator
  ходят к CKB RPC и p2p Pudge. `worker-i` видит только coordinator и свою `fnn-wi`; RPC Artist и Hub
  доступен только coordinator R-11.

## 4. Протокол одного кадра

### 4.1 Подготовка

Coordinator (сторона художника) в одном процессе Blender рендерит для каждого кадра `k` эталон 128×72 при
4 spp и секретный тайл 64×64 в `(x_k, y_k)` в полном разрешении с целевым spp и `seed_k`. Координаты
выбираются по эталону в зоне с ненулевой энтропией (дисперсия яркости выше порога) R-6.
Подготовка кадра `k` заканчивается до его диспатча; весь джоб не ждём, первые кадры уходят сразу
(допущение, ради старта за 5 с R-9).

### 4.2 Dispatch и рендер

- Свободному воркеру (не забанен, нет кадра «оплачен, не проверен») уходит `{job_id, k, seed_k, spp, res}`
  и ссылка на сцену.
- Демо-сцены лежат в образе воркера; загруженный `.blend` воркер берёт `GET /api/jobs/:id/scene` с
  токеном (допущение: в TECH доставка сцены не описана).
- Воркер рендерит кадр в PNG (§8.1).

### 4.3 Шифрование и инвойс

- `key = randomBytes(32)`, `nonce = randomBytes(12)`, `aad = job_id‖k‖worker_node_id` R-19,
  `ct‖tag = AES-256-GCM(key, nonce, png, aad)`; тег 16 байт в конце, как в WebCrypto.
- `new_invoice({amount, currency: "Fibt", payment_preimage: key, hash_algorithm: "sha256",
  description: "<job_id>:<k>"})` → `payment_hash = SHA-256(key)`.
- Метаданные `{k, nonce, aad, invoice}` — по WS, бинарный `ct‖tag` — `PUT /api/frames/:job/:k`.

### 4.4 Оплата

artist-agent для каждого кадра:
1. `parse_invoice` и проверки: сумма = цена кадра; payee — нода воркера, которому назначен кадр; алгоритм
   `sha256`; `payment_hash` новый; `description` = `<job_id>:<k>` (допущение). Несовпадение — не платим,
   CB с причиной `INVOICE_FAIL` (допущение).
2. `send_payment({invoice, max_fee_amount: MAX_FEE_SHANNONS})`.
3. Опрос `get_payment` до `Success` и `payment_preimage` из ответа. Поле `Option`: если при `Success` его
   нет — ошибка. `Failed` — одна повторная попытка, затем кадр в очередь без бана: сбой маршрута не вина
   воркера (допущение).

### 4.5 Проверка и вердикт

- Общий код `packages/protocol`: `SHA-256(preimage) == payment_hash` → AES-GCM decrypt с `aad` →
  PNG decode → уровни 1 и 2 (§5). PASS — кадр в таймлайн, воркеру следующее задание; FAIL — CB (§5.3).
- Авторитетный вердикт выносит artist-agent: джоб доходит до конца без вкладки; тот же путь — для add-on
  и e2e R-7.
- Браузер получает `ct`, `nonce`, `aad`, `invoice`, `preimage`, эталон и тайл и сам повторяет проверку через
  `crypto.subtle`; расхождение с серверным вердиктом показывает на кадре.
- PNG декодирует чистый JS из `protocol`, не Canvas: браузер не применит цветовой профиль, и вердикты Node и
  браузера совпадут (допущение).

### 4.6 Инварианты протокола

1. До оплаты кадра `k` по сети (API, WS, статика) идёт только его `ct‖tag`; открытого PNG нет нигде, кроме
   воркера. `output.*` содержит только кадры с PASS.
2. У воркера не больше одного кадра «оплачен, не проверен»: задание `k+1` — только после PASS по `k`.
   Потеря от жулика — не больше цены одного кадра плюс комиссия.
3. `(x_k, y_k)`, эталон и тайл кадра `k` не уходят воркерам; браузеру — только после `frame_paid(k)`.
   При переназначении `k` после CB тайл выбирается и рендерится заново (допущение: старые координаты раскрыты).

Проверки инвойса — §4.4, инвариант балансов и закрытый RPC — §3.3.

### 4.7 Форматы

- blob: `ct‖tag` как есть, `application/octet-stream`, длина = длина PNG + 16.
- `aad`: UTF-8 строка `<job_id>:<k>:<worker_node_id>`, `k` десятичное (допущение, фиксируется в protocol v0).
- `key`/`preimage`, `payment_hash`, `nonce`, `node_id` — hex с `0x`, нижний регистр (допущение).
- Цены, балансы, комиссии в API и событиях — shannon, целые JSON-числа (влезают в 2⁵³) (допущение).

## 5. Верификатор и Circuit Breaker

### 5.1 Уровни проверки

| Уровень | Проверка | Порог (env, калибруется) | Причина FAIL | Ловит |
| --- | --- | --- | --- | --- |
| 0 | GCM auth tag | — | `GCM_AUTH_FAIL` | ключ ≠ preimage |
| 1 | SSIM в градациях серого: кадр, уменьшенный до 128×72, против эталона | `SSIM_MIN=0.80` | `SSIM_FAIL` | мусор, чёрный или чужой кадр |
| 2 | кроп 64×64 в `(x_k, y_k)` против тайла: SSIM и отношение дисперсий Laplacian (кроп/тайл) | `TILE_SSIM_MIN=0.85`, `LAPLACE_RATIO_MIN=0.5` | `TILE_FAIL` | апскейл, заниженный spp |

- Ориентир — около 20 мс на уровни 1–2; в UI и README только замеренные цифры R-8.
- Даунскейл — усреднение по площади, SSIM — стандартный (Wang et al.); параметры окна фиксированы в коде и
  тест-векторах (допущение).
- Для `.blend` с другим соотношением сторон эталон — в той же пропорции, шириной 128 (допущение).

### 5.2 Детерминизм тайла

Для проверяемого рендера denoiser и adaptive sampling выключены; seed, spp, разрешение и версия Blender
фиксированы; все воркеры и coordinator — CPU с одним образом Blender R-2. Пороги калибруются на
записанном прогоне: честные кадры трёх сцен проходят с запасом, три атаки падают.

### 5.3 Circuit Breaker

- FAIL → воркер забанен до конца джоба (допущение: в следующем джобе он снова в пуле), событие
  `circuit_breaker {k, worker, reason, loss}`; `reason` — `GCM_AUTH_FAIL | SSIM_FAIL | TILE_FAIL | INVOICE_FAIL`;
  `loss` — цена кадра плюс комиссия (для `INVOICE_FAIL` — 0).
- Кадр `k` возвращается в очередь с новым тайлом, забаненный воркер из неё исключён.
- Забанены все воркеры — джоб завершается со статусом `failed` (допущение).

### 5.4 Атаки

`POST /api/demo/rogue {worker, mode}`, `worker` по умолчанию `W2` R-10. Режим действует до первого
срабатывания CB и сбрасывается, чтобы следующий судья увидел честный W2 (допущение).

| `mode` | Что делает воркер | Ожидаемый FAIL | Подпись в UI |
| --- | --- | --- | --- |
| `garbage` | шумовой PNG | `SSIM_FAIL` | Corrupted / Garbage Frame |
| `upscale` | рендер в 1/8 разрешения при 4 spp + бикубический апскейл | `TILE_FAIL`, SSIM проходит | Low-Sample / Upscale Cheat |
| `wrong_key` | шифрует случайным ключом ≠ preimage | `GCM_AUTH_FAIL` | Wrong AES Key |

## 6. Coordinator API

### 6.1 HTTP

| Метод | Назначение |
| --- | --- |
| `POST /api/jobs` | `{scene_id}` или multipart `.blend` (§8.3), `frames`, `price` → `{job_id, status, eta_s?}`; без `price` — `PRICE_PER_FRAME_SHANNONS`; `frames` и `price` ограничены сверху (допущение) |
| `GET /api/jobs/:id` | статус, прогресс, вердикты по кадрам — для add-on и перезагрузки вкладки (допущение) |
| `POST /api/jobs/:id/{pause,resume,cancel}` | управление джобом |
| `POST /api/jobs/:id/anchor` | → `{tx_hash}` (§7.2) |
| `PUT /api/frames/:job/:k` | `ct‖tag` от воркера, с токеном (в таблице TECH нет, есть в протоколе) |
| `GET /api/frames/:job/:k` | `ct‖tag`, `application/octet-stream` |
| `GET /api/jobs/:id/refs/:k` | эталон, тайл, `(x_k, y_k)`; 404 до `frame_paid(k)` (допущение) |
| `GET /api/jobs/:id/scene` | `.blend` джоба, только с токеном воркера (допущение) |
| `GET /api/jobs/:id/output.{zip,mp4}` | результат, только кадры с PASS R-15 |
| `GET /api/network` | ноды, каналы, балансы, пиры Hub, ссылки на funding tx |
| `POST /api/demo/rogue` | `{worker, mode}` (§5.4) |
| `GET /api/health` | `node_info` всех 5 нод, каналы `ChannelReady`, балансы выше порогов, Blender на месте; 200 или 503 |

Список демо-сцен (`scene_id`, название, число кадров) — константа в `protocol` (допущение).

### 6.2 События `/ws/jobs/:id`

- `job_state {status, position?, eta_s?}`, `status`: `queued | running | paused | cancelled | done | failed` (допущение);
- `frame_assigned {k, worker}`;
- `frame_encrypted {k, worker, invoice, payment_hash, nonce, aad}`;
- `frame_paid {k, preimage, fee, payment_ms}`;
- `frame_verified {k, ssim, tile_score, laplace_ratio, verify_ms, verdict}`; `verdict` — `PASS` или причина
  FAIL; `laplace_ratio` добавлен к TECH (допущение);
- `circuit_breaker {k, worker, reason, loss}`;
- `balances {artist, hub, workers}` — `local_balance` по каналам;
- `job_done`.

При подключении сервер присылает историю событий джоба, чтобы перезагруженная вкладка восстановила
состояние (допущение). Те же события пишутся в Replay.

### 6.3 Протокол `/ws/worker`

Авторизация — статический токен воркера из `WORKER_TOKENS`. Сообщения (допущение, фиксируются в protocol v0):
- worker → coordinator: `hello {worker, node_id, token}`; `frame_ready {job_id, k, nonce, aad, invoice}`
  после `PUT` blob; `frame_error {job_id, k, error}`;
- coordinator → worker: `assign {job_id, k, seed_k, spp, res, scene}`; `cancel {job_id}`; `rogue {mode | null}`.

### 6.4 Управление джобом и нагрузка

- Один live-джоб одновременно (глобальный lock); остальные в очереди с ETA, UI сразу предлагает Replay R-9.
- Pause: coordinator перестаёт диспатчить и платить; HTLC в полёте завершаются, новых нет R-14. Остаток —
  `local_balance` Artist из `list_channels`. Resume продолжает. Cancel = Pause + снятие lock; проверенные
  кадры остаются в output (допущение).
- Rate limit по IP: `POST /api/jobs`, `/api/demo/rogue`, `/anchor`.
- Демо-джоб по умолчанию — 24 кадра (допущение) R-4.

## 7. CKB L1

### 7.1 Worker Stake Cell

По одной на воркера; создаёт `scripts/register-workers.ts`, повторный запуск не дублирует. Lock — ключ
воркера (допущение: CKB-ключ ноды `fnn-wi`, вне git); data — `{fnn_node_id, hw_profile}` в JSON UTF-8
(допущение); capacity служит стейком (`STAKE_CKB`, допущение).

### 7.2 Reputation Cell и anchor

- Одна на систему. Lock — ключ coordinator (`COORDINATOR_PRIVKEY`), type — Type ID, data — накопительные
  счётчики по воркерам и последний receipt `{job_id, verified, failed, cb_trips, merkle_root(payment_hashes)}`
  в JSON UTF-8 (допущение) R-3.
- `merkle_root`: SHA-256, листья — `payment_hash` всех оплаченных кадров джоба в порядке оплаты, нечётный
  последний узел дублируется (допущение).
- Anchor поглощает ячейку и создаёт заново: capacity не растёт, история транзакций в Explorer — аудит-трейл.
  Anchor-ы строго по очереди: следующий ждёт коммита предыдущего.
- `POST /api/jobs/:id/anchor` отдаёт `tx_hash` сразу после отправки, UI показывает pending → committed и
  ссылку на Explorer R-17. Повторный anchor того же джоба — прежний `tx_hash` (допущение).

### 7.3 Ограничения MVP

Репутацию подписывает coordinator, а не воркер; slashing и ончейн-владение репутацией — roadmap. CB сам на
L1 не пишет: `cb_trips` попадает в receipt при anchor R-3.

## 8. Blender

### 8.1 Команда рендера

```
blender -b --disable-autoexec scene.blend \
  --python-expr "<seed, spp, res, denoise off, adaptive off; для тайла: use_border, use_crop_to_border, border_*>" \
  -t 2 -o /tmp/job/<id>/f_#### -F PNG -f <k>
```

- Аргументы применяются по порядку: всё, что меняет настройки, — до `-f`.
- `--disable-autoexec` блокирует только скрипты и драйверы внутри `.blend`; наш `--python-expr` выполняется.
- Демо-сцены — 1,5–3 с на кадр на CPU (например, 960×540); запуск процесса ~1–2 с заложен в бюджет.
- Для своего `.blend` coordinator ограничивает `res` и `spp` (`CUSTOM_MAX_RES`, `CUSTOM_MAX_SPP`), чтобы кадр
  укладывался в timeout (допущение).

### 8.2 Песочница

- `timeout 60s` на процесс, `-t 2`, лимит памяти и CPU контейнера, запись только в `/tmp/job/<id>`
  (корневая ФС read-only, `/tmp` — tmpfs; допущение). Выхода в интернет нет (§3.3).
- Эталоны и тайлы для загруженного `.blend` рендерятся в такой же песочнице.

### 8.3 Загрузка `.blend`

- До 25 МБ, больше — 413.
- Файл начинается с `BLENDER` либо сжат zstd (`28 B5 2F FD`) или gzip (`1F 8B`) и после распаковки
  начинается с `BLENDER`. Иначе 400.
- Только упакованные ресурсы, внешние файлы не поддерживаются (допущение).

### 8.4 Демо-сцены

Три эффектные сцены (рабочие названия: Neon Fiber Crystal, Architectural Loft, Low-Poly Cyber Rover),
1,5–3 с на кадр на CPU. Кадры анимации заметно различаются (иначе уровень 1 не поймает чужой кадр), есть
текстурные зоны под тайл. Ассеты свои или CC0 (допущение).

### 8.5 Add-on

`addon/framemesh_addon.py` — тонкий клиент на `urllib` для Blender 4.x+, панель Render Properties → FrameMesh:
- URL coordinator, цена за кадр, статус канала (`GET /api/network`);
- «Render on FrameMesh»: сохранить `.blend` → `POST /api/jobs` → опрос `GET /api/jobs/:id` → скачать
  проверенные PNG (`output.zip`) в `scene.render.filepath`.

Расшифровку и проверку делает artist-agent: в stdlib Python Blender нет AES-GCM. Файл скачивается из Studio.

## 9. Web Studio

### 9.1 Главный экран

- Шапка: бейдж `● Live Pudge Testnet` или `Replay`, переключатель Live / Replay, ссылка на `/guide`.
- Topology Bar: 5 нод, балансы каналов в CKB, пиринг Hub с публичной нодой, ссылки на funding tx в Explorer.
- Выбор сцены: 3 демо-сцены в один клик и «Upload custom `.blend`». Стенд занят — очередь, ETA и кнопка Replay.
- Таймлайн: кадр сначала виден как мозаика из байт шифротекста; после `frame_paid` браузер расшифровывает
  его, и кадр проявляется. Платёжный лог: сумма, мс, `SHA-256 OK`, SSIM, тайл.
- Inspector по клику на кадр: инвойс `fibt…`, `payment_hash`, `payment_preimage`, `SHA-256 match ✓`, время
  платежа, SSIM, tile score, статус CB, воркер; при `TILE_FAIL` — два увеличенных тайла рядом: эталон и кроп.
- Панель «Inject Rogue Worker» с тремя режимами (§5.4). При CB — красный баннер с причиной и потерей,
  W2 отрезан, честные воркеры доводят джоб до 100%.
- Pause / Resume / Cancel; на паузе — остаток в канале Artist.
- Финал: видео в плеере, скачать ZIP и MP4, кнопка «Anchor Worker Reputation on CKB L1» → `tx_hash` и
  ссылка на Explorer. Вкладка Download Add-on.
- Суммы в CKB, USD не показываем R-12. Язык интерфейса — английский (допущение: судьи международные).

### 9.2 Страница `/guide`

«Judges' 2-Minute Test» — 5 шагов с чекбоксами R-13:
1. Запустить рендер и увидеть расшифровку кадров по preimage.
2. «Inject Rogue Worker» → Circuit Breaker.
3. Pause → неизрасходованное осталось в канале.
4. Inspector: `SHA-256(preimage) = payment_hash`, балансы каналов.
5. Anchor → свежая транзакция в Pudge Explorer.

Ниже — таблица §11 и таблица метрик (§10.3).

### 9.3 Требования к виду

Тёмный студийный UI в духе Blender, DaVinci, Linear; моноширинные цифры для мс, CKB и хэшей; текст не
перекрывается. Вёрстка корректна на 1440×900, 1280×720 и мобильных (без горизонтального скролла).
0 ошибок в Console.

### 9.4 Replay

- Coordinator пишет все WS-события и blob-ы прогона в `replays/<run>/`; лучший прогон `scripts/export-replay.ts`
  копирует в `apps/web/public/replay/`.
- В Replay браузер выполняет настоящие SHA-256, AES-GCM, SSIM и tile-check на записанных данных, платежей
  нет, в шапке бейдж `Replay`. Работает без backend.
- Запись — до ~30 МБ, иначе уменьшить разрешение сцен (допущение).

## 10. Эксплуатация

### 10.1 Деплой

Docker Compose на одном VPS; Caddy — HTTPS и единственный открытый наружу сервис. `restart: unless-stopped`
и healthcheck у каждого сервиса. VPS и домен дают люди.

### 10.2 Ребаланс

Cron в coordinator: если `local_balance` Artist ниже `ARTIST_MIN_BALANCE_SHANNONS` (допущение), воркеры
платят обратно по маршруту W→Hub→Artist на инвойс ноды Artist. Во время live-джоба не запускается.

### 10.3 Метрики

На каждый кадр строка в `replays/<run>/metrics.jsonl` (путь — допущение): `render_ms`, `encrypt_ms`,
`payment_ms` (от `send_payment` до `Success`), `verify_ms`, `blob_bytes`, `fee`. `scripts/metrics.ts` считает
p50, p95, success rate и печатает таблицу для README и `/guide`; таблица — из прогона на 30 кадров R-4.

### 10.4 Конфигурация

`.env.example` из TECH:

```
FNN_ARTIST_RPC= FNN_HUB_RPC= FNN_W1_RPC= FNN_W2_RPC= FNN_W3_RPC=
PRICE_PER_FRAME_SHANNONS= HUB_FEE_PPM=50000 MAX_FEE_SHANNONS=
CKB_RPC_URL= COORDINATOR_PRIVKEY= WORKER_TOKENS=
SSIM_MIN=0.80 TILE_SSIM_MIN=0.85 LAPLACE_RATIO_MIN=0.5
```

Плюс (допущение): `ARTIST_MIN_BALANCE_SHANNONS`, `STAKE_CKB`, `CUSTOM_MAX_RES`, `CUSTOM_MAX_SPP`, лимиты
rate limit; `PRICE_PER_FRAME_SHANNONS=15000000` (0,15 CKB). Каждая переменная из кода есть в `.env.example`.

### 10.5 Безопасность

Ключи (`COORDINATOR_PRIVKEY`, ключи нод) вне git, gitleaks в CI. Остальное — в своих разделах: сети и RPC
§3.3, токены воркера §6.1, загрузка §8.3, песочница Blender §8.2.

## 11. Настоящее и симулированное

Единственный источник для `/guide` и README R-16.

| Компонент | Статус | Пояснение |
| --- | --- | --- |
| 5 нод `fnn v0.10.1`, каналы, мультихоп, комиссия Hub 5% | настоящее, Pudge Testnet | funding tx в Explorer, пиринг Hub с публичной нодой |
| Рендер Blender Cycles | настоящее | рендер идёт во время демо, 3 процесса `blender -b` на сервере, CPU |
| AES-256-GCM, `SHA-256(preimage)`, расшифровка | настоящее | WebCrypto в браузере судьи; авторитетный вердикт — тот же код на сервере |
| Верификатор, Circuit Breaker, 3 атаки | настоящее | атаку включает кнопка: W2 по команде начинает жульничать |
| Worker Stake Cell, Reputation Cell | настоящее, Pudge Testnet | репутацию подписывает coordinator, не воркер; slashing нет |
| Blender Add-on | настоящее | расшифровку и проверку за него делает сервер |
| Сторона художника | симуляция | нода Artist и artist-agent на нашем VPS; платит не кошелёк судьи |
| Воркеры | симуляция | 3 наших контейнера на одном VPS; в продакшене — чужие машины |
| Ребаланс каналов | служебное | воркеры возвращают CKB художнику, чтобы демо не останавливалось |
| Деньги | тестнет | тестовые CKB без денежной стоимости |
| Replay | запись | настоящий прошлый прогон; проверка заново, платежей при просмотре нет |

## 12. Тестирование

unit (vitest) — `protocol` и coordinator с фейковым `fnn` на фикстурах; Playwright (`e2e/`) — UI против
стенда и Replay; `npm run test:e2e` (`scripts/verify-e2e.ts`) — живой стенд R-18. Сценарии — `ACCEPTANCE.md`.

## 13. Риски

1. **Поля RPC** сверены по `develop`, а не по `v0.10.1` — проба M0 и фикстуры (§2.2).
2. **Проверка payee**: если инвойс `v0.10.1` не несёт ключ получателя, проверку переделать после пробы M0.
3. **Детерминизм тайла** — §5.2; пороги калибруются на реальном прогоне.
4. **Задержки Pudge Testnet** при судействе — Replay.
5. **RPC `fnn` без авторизации** — только внутренние сети, своя сеть у каждого воркера.
6. **Ликвидность** — ребаланс; тестовые CKB на стенд люди добывают заранее.
7. **CPU стенда**: 3 воркера по 2 потока плюс эталоны; второй джоб ждёт в очереди; проверка под 5 вкладками.
8. **Старт за 5 с** при подготовке эталонов и холодном Blender — подготовка покадровая, первые кадры сразу.
