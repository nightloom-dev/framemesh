# FrameMesh — техническая реализация

P2P-рендер-ферма Blender Cycles. Воркер шифрует кадр ключом, который одновременно служит `payment_preimage` его Fiber-инвойса. Художник получает ключ только после оплаты и проверяет кадр примерно за 20 мс. Если воркер жульничает, он теряет доступ после первого же кадра.

## Стек

| Слой | Выбор |
|---|---|
| Платежи | `fnn v0.10.1`, CKB Pudge Testnet, JSON-RPC через тонкий `fetch`-клиент (без canary SDK) |
| L1 | `@ckb-ccc/ccc` |
| Рендер | Blender 4.x, Cycles CPU, `blender -b --disable-autoexec` |
| Backend | Node 22 + TypeScript, Fastify + `ws` |
| Frontend | React + Vite + TS, WebCrypto, Canvas |
| Общий код | `packages/protocol`: типы сообщений, AES-GCM, SSIM, tile-check; один и тот же код работает в браузере и в Node |
| Infra | Docker Compose на одном VPS, Caddy (HTTPS) |

## Репозиторий

```
apps/web            Studio UI
apps/coordinator    диспетчер, artist-agent, L1 anchor, запись replay
apps/worker         демон воркера (×3)
packages/protocol   типы, crypto, verifier
addon/framemesh_addon.py
scenes/*.blend
infra/              docker-compose.yml, конфиги fnn, network.json
scripts/            setup-channels.ts, register-workers.ts, rebalance.ts, metrics.ts, verify-e2e.ts
```

## Топология (hosted demo)

5 нод `fnn`: Artist, Hub, W1, W2, W3. Все во внутренней docker-сети, RPC наружу не открывается.

```
Artist ──ch──▶ Hub ──ch──▶ W1 / W2 / W3
                 └── peer ── публичная нода Pudge Testnet
```

- `Artist → Hub`: средства художника.
- `Hub → Wi`: средства Hub дают воркеру inbound-ликвидность. Эти каналы открывает Hub, и в его `open_channel` явно задаётся `tlc_fee_proportional_millionths: 50000` (5%; по умолчанию 1000, то есть 0,1%). Позже значение можно поменять через `update_channel`.
- Маршрут всегда `Artist → Hub → Wi`. Инвариант для UI и тестов: `Δartist = Δworker + hub_fee` с точностью до shannon.
- `scripts/setup-channels.ts` выполняет `connect_peer` и `open_channel`, ждёт `ChannelReady` и пишет `node_id`, `channel_id` и funding tx в `infra/network.json`. Оттуда их берут UI и README.

## Протокол одного кадра `k`

1. **Подготовка (artist-side, до диспатча).** Coordinator в одном процессе Blender рендерит:
   - эталон 128×72 при 4 spp для каждого кадра;
   - секретный тайл 64×64 `(x_k, y_k)` в полном разрешении с целевым spp и `seed_k`. Координаты выбираются в зоне с ненулевой энтропией.

   Координаты тайла воркеру не передаются.
2. **Dispatch.** Свободному воркеру уходит `{job_id, k, seed_k, spp, res}`.
3. **Worker.** Рендер в PNG. Затем `key = randomBytes(32)`, `nonce = randomBytes(12)`, `aad = job_id‖k‖worker_node_id` и `ct‖tag = AES-256-GCM(key, nonce, png, aad)`.
4. **Worker → своя нода.** Вызов `new_invoice({amount, currency: "Fibt", payment_preimage: key, hash_algorithm: "sha256", description: "<job_id>:<k>"})`. В ответе `payment_hash = SHA-256(key)`. Указывать `sha256` обязательно: по умолчанию используется `ckb_hash` (blake2b), а его нет в WebCrypto.
5. **Worker → coordinator.** Метаданные `{k, nonce, aad, invoice}` идут по WS, бинарный `ct‖tag` — через `PUT /api/frames/:job/:k`.
6. **Artist-agent.**
   - `parse_invoice`: проверить amount, что payee — известный воркер, что используется `sha256`, что `payment_hash` уникален.
   - `send_payment({invoice, max_fee_amount})`.
   - Опрашивать `get_payment`, пока статус не станет `Success`, и взять `payment_preimage` из ответа. Поле `Option`: если при `Success` его нет, это ошибка.
7. **Проверка** (общий код из `packages/protocol`): `SHA-256(preimage) == payment_hash`, затем AES-GCM decrypt с `aad`, PNG decode, Tier 1 и Tier 2.
8. **Итог.** При PASS кадр уходит в таймлайн, а воркер получает следующее задание. При FAIL срабатывает Circuit Breaker.
9. **Браузер** получает `ct`, `nonce`, `aad`, `invoice`, `preimage` и эталоны и сам повторяет шаг 7 через `crypto.subtle`. В DevTools → Network видно, что до оплаты по сети шёл только шифротекст.

**Потеря не больше одного кадра.** У воркера в любой момент не больше одного кадра со статусом «оплачен, но не проверен»: задание `k+1` он получает только после PASS по кадру `k`.

Авторитетный вердикт выносит artist-agent. Поэтому джоб доходит до конца, даже если вкладку закрыли, и тот же путь работает для add-on и E2E. Браузер проверяет независимо и показывает расхождение, если оно есть.

## Верификатор и Circuit Breaker

| Tier | Проверка | Стартовый порог (калибруется по реальному прогону) | Что ловит |
|---|---|---|---|
| 0 | GCM auth tag | — | ключ ≠ preimage |
| 1 | SSIM в градациях серого, 128×72, против эталона | `< 0.80` → FAIL | мусор, чёрный кадр, чужой кадр |
| 2 | Кроп 64×64 в `(x_k, y_k)`: SSIM и отношение дисперсий Laplacian | SSIM `< 0.85` или ratio `< 0.5` → FAIL | апскейл, заниженный spp |

- **Детерминизм тайла.** Для проверяемого рендера denoiser и adaptive sampling выключены. Seed, spp и версия Blender фиксированы. В демо все воркеры — CPU с одним и тем же образом Blender.
- **FAIL.** Воркер банится, причина (`GCM_AUTH_FAIL`, `SSIM_FAIL` или `TILE_FAIL`) и потеря (цена одного кадра) отправляются событием в UI. Кадр `k` возвращается в очередь, забаненный воркер из неё исключается.
- **Режимы rogue** для W2 включаются через `POST /api/demo/rogue {mode}`:
  - `garbage` — шумовой PNG;
  - `upscale` — рендер в 1/8 разрешения при 4 spp и бикубический апскейл;
  - `wrong_key` — шифрование случайным ключом, отличным от preimage.

## Pause / Cancel

Pause означает, что coordinator перестаёт диспатчить и платить. HTLC, которые уже в полёте, завершаются, новых не создаётся. Остаток UI берёт из `list_channels` (`local_balance` у Artist).

## CKB L1 (`@ckb-ccc/ccc`)

- **Worker Stake Cell**, по одной на воркера. Её один раз создаёт `register-workers.ts`. Lock — ключ воркера, data — `{fnn_node_id, hw_profile}`, capacity служит стейком.
- **Reputation Cell**, одна на всю систему. Lock — ключ coordinator, type — Type ID, data — накопительные счётчики по воркерам и последний receipt `{job_id, verified, failed, cb_trips, merkle_root(payment_hashes)}`.
  - Каждый anchor поглощает ячейку и создаёт её заново, поэтому capacity не растёт, а история транзакций в Explorer служит аудит-трейлом.
  - Anchor-ы выполняются строго по очереди: следующий ждёт коммита предыдущей транзакции, потому что индексатор видит только подтверждённые ячейки.
- Честное ограничение: в MVP репутацию подписывает coordinator, а не воркер. Slashing и ончейн-владение репутацией — roadmap.

## Coordinator API

| Метод | Назначение |
|---|---|
| `POST /api/jobs` | `{scene_id}` или multipart `.blend` (≤ 25 МБ), `frames`, `price` → `job_id` |
| `POST /api/jobs/:id/{pause,resume,cancel}` | управление джобом |
| `POST /api/jobs/:id/anchor` | → `tx_hash` |
| `GET /api/frames/:job/:k` | `ct‖tag`, `application/octet-stream` |
| `GET /api/jobs/:id/output.{zip,mp4}` | результат |
| `GET /api/network` | ноды, каналы, балансы, ссылки на funding tx |
| `POST /api/demo/rogue` | `{worker, mode}` |
| `GET /api/health` | `node_info` всех 5 нод, каналы в `ChannelReady`, балансы выше порогов, Blender на месте |

События WS `/ws/jobs/:id`:
- `frame_assigned`;
- `frame_encrypted {k, worker, invoice, payment_hash, nonce, aad}`;
- `frame_paid {k, preimage, fee, payment_ms}`;
- `frame_verified {k, ssim, tile_score, verify_ms, verdict}`;
- `circuit_breaker {worker, reason, loss}`;
- `balances`;
- `job_done`.

Воркеры подключаются к `/ws/worker` и авторизуются статическим токеном из env.

## Blender

```
blender -b --disable-autoexec scene.blend \
  --python-expr "<seed, spp, res, denoise off; для тайла: use_border, use_crop_to_border, border_*>" \
  -o /tmp/job/<id>/f_#### -F PNG -f <k>
```

- `--disable-autoexec` блокирует только скрипты и драйверы внутри `.blend`. Наш `--python-expr` выполняется.
- Ограничения: `timeout 60s`, `--threads 2`, лимит памяти контейнера, запись только в `/tmp/job/<id>`, у контейнера воркера нет выхода в интернет (только внутренняя сеть).
- Загрузка файла: до 25 МБ, magic `BLENDER`, zstd (`28 B5 2F FD`) или gzip (`1F 8B`). Эталоны для пользовательского `.blend` рендерятся в такой же песочнице.
- Демо-сцены подбираются под 1,5–3 с на кадр на CPU, например 960×540. Запуск Blender стоит около 1–2 с на процесс, это заложено в бюджет.

## Blender Add-on

`framemesh_addon.py` — тонкий клиент на `urllib`. Добавляет панель в Render Properties → FrameMesh:
- URL координатора, цена за кадр, статус канала (`GET /api/network`);
- кнопка «Render on FrameMesh»: сохранить `.blend` → `POST /api/jobs` → опрос статуса → скачать проверенные PNG в `scene.render.filepath`.

Расшифровку и проверку выполняет artist-agent: в stdlib Python из поставки Blender нет AES-GCM.

## Эксплуатация

- **Нагрузка.** Одновременно идёт только один live-джоб (глобальный lock). Остальные стоят в очереди с ETA или запускают Replay. На `POST /api/jobs` действует rate limit по IP.
- **Rebalance (cron).** Если `local_balance` у Artist ниже порога, воркеры платят обратно по маршруту `W → Hub → Artist` на инвойс ноды Artist.
- **Replay.** Coordinator пишет все WS-события и blob-ы в `replays/<run>/`. Лучший прогон экспортируется в `apps/web/public/replay/`. В режиме Replay браузер выполняет настоящие SHA-256, AES-GCM, SSIM и tile-check на записанных данных, в шапке горит бейдж `Replay`.
- **Метрики.** Для каждого кадра в JSONL пишутся `render_ms`, `encrypt_ms`, `payment_ms` (от `send_payment` до `Success`), `verify_ms`, `blob_bytes` и `fee`. `scripts/metrics.ts` считает p50, p95 и success rate и выдаёт таблицу для README.
- **Рестарты.** `restart: unless-stopped` и healthcheck на каждом сервисе.

## E2E (`npm run test:e2e`)

Node-скрипт против живого стенда:

1. Джоб из 10 кадров: все PASS, балансы сходятся до shannon.
2. `wrong_key`: `GCM_AUTH_FAIL`, потеря = 1 кадр, кадр переназначен.
3. `garbage` даёт `SSIM_FAIL`. `upscale` даёт `TILE_FAIL` при том, что SSIM проходит. В обоих случаях кадр переназначен.
4. Pause: за 10 с нет ни одного нового `send_payment`.
5. Anchor: `tx_hash` находится через CKB RPC `get_transaction`.

## `.env.example`

```
FNN_ARTIST_RPC= FNN_HUB_RPC= FNN_W1_RPC= FNN_W2_RPC= FNN_W3_RPC=
PRICE_PER_FRAME_SHANNONS= HUB_FEE_PPM=50000 MAX_FEE_SHANNONS=
CKB_RPC_URL= COORDINATOR_PRIVKEY= WORKER_TOKENS=
SSIM_MIN=0.80 TILE_SSIM_MIN=0.85 LAPLACE_RATIO_MIN=0.5
```

## Риски

1. **Версия RPC.** Поля сверены по README из ветки `develop`: `new_invoice.payment_preimage`, `hash_algorithm: sha256`, `currency: Fibt`, `GetPaymentCommandResult.payment_preimage`. До фиксации версии перепроверить их на теге `v0.10.1`, потому что ветка `develop` может уже содержать изменения из 0.11.
2. **Детерминизм тайла.** Шум Cycles на CPU и на GPU расходится, на края кропа влияет denoiser. Нужно держать denoise off, одинаковые spp и seed и калибровать пороги на реальном прогоне.
3. **Задержки Pudge Testnet** во время судейства. Страховка — Replay.
4. **У `fnn` RPC нет авторизации.** По умолчанию он слушает `127.0.0.1:8227`. В compose его нужно открыть только во внутренней сети и никогда не публиковать порт наружу.
