# Архитектура framemesh

> Фиксируется в M0, проходит апрув на демо M0. Расхождение с кодом разбирает `arch-auditor`.

## Стек

Node 22 + TypeScript (erasable, запуск `node file.ts`), npm workspaces (ADR-0003); `node:http` + `ws`
(coordinator, ADR-0004; SPEC §3.1 называет Fastify — отход по ADR-0016); React + Vite (web,
ADR-0007); `fnn v0.10.1` на CKB Pudge, `@ckb-ccc/ccc` (L1, ADR-0004); Blender 4.5 CPU;
Docker Compose + Caddy на одном VPS; vitest, Playwright, dependency-cruiser (ADR-0002). Детали — SPEC §3.1.

## Модули

| Модуль | Назначение | Владелец | Док |
| --- | --- | --- | --- |
| root | workspaces, TS, lint, vitest, Playwright, CI, `npm run` скриптов | naezo | ADR-0003 |
| protocol | контракт: типы, общие константы (ADR-0015), `aad`, AES-GCM, SHA-256, merkle, PNG, SSIM, `verifyFrame`, `summarizeMetrics`, фикстуры | naezo | `docs/modules/protocol.md` |
| web | лендинг `/`, приложение `/app/*` (Overview, New render, Renders, страница джоба, Replay, Network, Add-on — ADR-0021), `/guide`, проверка кадров в браузере; образ `apps/web/Dockerfile` | naezo | `docs/modules/web.md`, `web-site.md` |
| addon | `framemesh_addon.py` на `urllib` | naezo | `docs/modules/addon.md` |
| scenes | 3 демо-сцены `.blend` | naezo | `docs/modules/scenes.md` |
| acceptance | `verify-e2e.ts`, `metrics.ts`, `export-replay.ts`, `e2e/` | naezo | шапки скриптов, `e2e/README.md` |
| fnn | тонкий JSON-RPC клиент `fnn`; `setupChannels` для `npm run setup-channels`; `rebalance` (W→Hub→Artist) для `npm run rebalance` и таймера coordinator; `FakeFnn` (`/fixtures`) | unwinned | `docs/modules/fnn.md`; `contracts/fnn-rpc.md` |
| coordinator | API/WS, очередь и rate limit, загрузка `.blend`, эталоны, artist-agent, CB, rogue, `output.{zip,mp4}` (ffmpeg), L1 (`src/l1/`: Stake Cells, Reputation Cell, anchor), Replay-запись, метрики, health, таймер ребаланса (`REBALANCE_INTERVAL_MS`, по умолчанию выключен) | unwinned | `docs/modules/coordinator*.md` |
| worker | рендер Blender (песочница загруженной сцены), шифрование, `new_invoice`, `PUT` blob, атаки, вход `render-cli` | unwinned | `docs/modules/worker*.md` |
| infra | compose, ноды, каналы, Caddy, входы `npm run register-workers` (Stake Cells) и `npm run rebalance`; стенд к судейству — framemesh-ykp.4 | unwinned | `docs/modules/infra*.md` |

## Границы и контракты

- Пакеты общаются только через точки входа `@framemesh/<пакет>`; apps друг друга не импортируют
  (INV-6…INV-13, dependency-cruiser; проверку гонять в каталоге со своим `npm ci` — ADR-0011).
- `@framemesh/protocol` — контракт всех сторон (`contracts/protocol.md`, ADR-0005), лист графа, без Node API.
- `@framemesh/fnn` — только сервер: coordinator, worker, скрипты infra; web его не импортирует.
- `ws` и `@ckb-ccc/ccc` — только `apps/coordinator` (ADR-0004); `@ckb-ccc/ccc` импортирует один файл `src/l1/ccc-client.ts`.
- Стыки процессов: HTTP и WS coordinator (SPEC §6), blob `ct‖tag`, `infra/network.json`,
  `replays/<run>/` — их типы в protocol. Вход `node apps/worker/src/render-cli.ts` (JSON в stdin → PNG в stdout,
  ADR-0006) — стык coordinator и worker вне protocol, формат — `docs/modules/worker-render-cli.md`.
- INV-6…INV-11 — про импорты. Тест может читать файл чужого модуля как данные (`node:fs`), это не ребро графа:
  тесты protocol читают `packages/fnn/fixtures/live/paid-pair.json` (AC-1) и
  `apps/web/public/replay/synthetic/metrics.jsonl`. Переезд такого файла — сообщение владельцу теста.
- INV-9 проверяет только `src/` (импорт из `<workspace>/test/` — тоже нарушение, ADR-0011): инструменты разработки вне него берут фикстуры и фейки по делу
  (`apps/coordinator/scripts/dev-stand.ts` — `FakeFnn`, `apps/web/scripts/make-synthetic-replay.ts`).
- Скрипты `scripts/` и `e2e/` правила INV-6 не проверяют; скрипты naezo берут только `@framemesh/protocol`.
  Исключения (все у unwinned): `scripts/setup-channels.ts` → `packages/fnn/scripts/setup-channels.ts`,
  `scripts/register-workers.ts` → `apps/coordinator/scripts/register-workers.ts` (логика — `apps/coordinator/src/l1/`),
  `scripts/rebalance.ts` → `packages/fnn/scripts/rebalance.ts` (логика — `packages/fnn/src/rebalance.ts`).

## Потоки данных

```
web ──HTTP/WS──▶ coordinator ──WS /ws/worker──▶ worker ─▶ Blender ─▶ AES-GCM ─▶ fnn Wi new_invoice
                     │  ▲                          └── PUT blob ct‖tag ──▶ coordinator
                     │  └─ artist-agent: parse_invoice → send_payment (Artist→Hub→Wi) → preimage
                     └─ verifyFrame (protocol) → frame_verified / circuit_breaker → web (повтор проверки)
```

Кадр: `assign` → рендер → шифрование ключом = preimage → инвойс → `frame_ready` → проверки инвойса →
оплата → preimage → `verifyFrame` → PASS (следующий кадр воркеру) или CB (бан, кадр в очередь с новым
тайлом). До `frame_paid(k)` наружу идёт только `ct‖tag`.

Эталон и тайл кадра: coordinator запускает `render-cli` модуля worker дочерним процессом, проверяет PNG
`decodePng` и отдаёт `FrameRefs` (`GET /api/jobs/:id/refs/:k?h=`) только после `frame_paid`. Браузер:
`useFrameVerification` (web `src/verify/`) берёт blob и refs через `JobSource` и сам зовёт `verifyFrame`.

Своя сцена: Studio или add-on → multipart `POST /api/jobs` (`blend`, `frames`, `price`, `width`, `height`, `spp`;
ADR-0009) → `assign.scene = 'upload'` → воркер берёт файл `GET /api/jobs/:id/scene` с токеном и рендерит в
песочнице Blender (`docs/modules/worker-blender.md`); эталоны той же сцены — через `render-cli` (ADR-0006).

Финал: кадры с PASS → `GET /api/jobs/:id/output.zip` и `output.mp4` (ffmpeg в образе coordinator) — Studio и
add-on (он опрашивает `GET /api/jobs/:id` до `done`); `POST /api/jobs/:id/anchor` → Reputation Cell через
`@ckb-ccc/ccc`, статус — `JobInfo.anchor`. Stake Cells воркеров ставит `npm run register-workers`.

Replay: coordinator пишет `replays/<run>/` (формат — `contracts/protocol.md`; в конце джоба — и `output.{zip,mp4}`) → `npm run export-replay -- <run>`
копирует в `apps/web/public/replay/<run>/` и делает записью по умолчанию (`/replay/index.json`: `default`,
`outputs`) → web на `/app/replay` читает её
статикой через `createReplaySource` (тот же интерфейс `JobSource`), без backend. `npm run metrics` и `/guide`
считают сводку `summarizeMetrics`.

Ребаланс (SPEC §10.2): `npm run rebalance` или таймер coordinator (`REBALANCE_INTERVAL_MS`; проход — только когда нет
активного джоба) → `rebalance()` из `@framemesh/fnn`: воркеры платят Artist обратно W→Hub→Artist, если его баланс в
канале к Hub ниже `ARTIST_MIN_BALANCE_SHANNONS`.

Стенд: Caddy (`infra/Caddyfile`) — `/api/*`, `/ws/jobs/*` → coordinator, остальное → `web:80` (сервис
`web` из `apps/web/Dockerfile`, раздаёт и `framemesh_addon.py`). `/ws/worker` наружу не идёт.

## Решения

См. `adr/`: 0002 — тулчейн; 0003 — монорепо и границы; 0004 — `ws` и `@ckb-ccc/ccc` у unwinned; 0005 —
контракт protocol v0; 0006 — coordinator рендерит эталоны, запуская вход командной строки `apps/worker`
дочерним процессом (без импорта между apps); 0007 — стек web; 0009 — protocol v0.1 (необязательные поля,
строгий `decodePng`, INV-9 на фикстуры и фейки); 0011 — проверка границ не слепнет (INV-12, `test/` в INV-9);
0013 — двойники в `apps/*` под INV-9, внешний пакет только из своего манифеста (INV-13);
0015 — protocol v0.2: общие константы контракта вместо копий в модулях; 0016 — coordinator на `node:http`
без Fastify; 0017 — заметки модулей и контракты на английском (их читает судья), процесс — на русском;
0019 — каждый сетевой запрос web со сроком и отменой, `fetch` только в четырёх местах (INV-14);
0021 — структура сайта: лендинг, приложение под `/app` из страниц, маршруты своим кодом, без логина.
Номеров 0008, 0010, 0012, 0014, 0018 и 0020 нет.
