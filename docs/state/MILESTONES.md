# Вехи

Веха = вертикальный срез, который можно запустить и посмотреть. Текущая — с `status: active`.
Статусы: planned · active · demo (ждёт гейтов) · done. Гейты выключены (хакатон): демо — сообщением
`to:human`. Сроки и деление — `docs/spec/PHASE0.md` §2, §6.

## M0: Монорепо, контракт v0, пробы, compose — status: active (половина naezo закрыта 13.12; остались пробы unwinned: fnn стадия 2, ccc)

- Эпик: framemesh-f9q (срок 2026-12-14 06:00Z)
- Гейты: нет (`gates = false`)
- Цель: корень монорепо, контракт `protocol` v0, пробы `fnn`/Blender/ccc и протокольные, compose 5 нод.
- Сценарии: AC-0.1, AC-0.2, AC-0.3.
- Критерии демо: `scripts/verify` зелёный на main локально и в CI; `contracts/protocol.md` и
  `contracts/fnn-rpc.md` согласованы лидами; заметки проб в `docs/architecture/contracts/`; допущения
  из `ASSUMPTIONS.md` показаны.
- Как запустить демо (половина naezo; половина unwinned — пробы fnn/Blender/ccc и compose — допишет он):
  `npm ci && scripts/verify` — зелёный гейт (AC-0.1); `npx vitest run packages/protocol` — фикстуры и
  крипта контракта (AC-0.3); `npx playwright test e2e/probe-m0.spec.ts` — пробы WebCrypto,
  `DecompressionStream`, `routeWebSocket`; `blender -b --factory-startup -t 2 --python addon/test_render.py`
  (Blender 4.5.17) — add-on против мока coordinator. Контракт: `docs/architecture/contracts/protocol.md`.
- Новые допущения: A-1…A-5
- Отчёт арх-аудита: —

## M1: Один джоб насквозь на Pudge, кадры расшифровываются в Studio — status: active

- Эпик: framemesh-920 (срок 2026-12-15 12:00Z)
- Сценарии: AC-1…AC-4, AC-7, AC-8, AC-31, AC-32.
- Критерии демо: джоб из 10 кадров на Pudge от Studio до расшифрованного таймлайна; верификатор на
  тест-векторах трёх сцен; чистый clone.
- Как запустить демо (половина naezo; стенд на Pudge и VPS — допишет unwinned):
  Replay без backend — `npm ci && npm run dev -w @framemesh/web`, открыть `/?mode=replay` (запись
  `synthetic`: 12 кадров, чужой ключ W2 на кадре 5, Circuit Breaker, переназначение; `?speed=20` — быстро);
  верификатор — `npx vitest run packages/protocol` (15 векторов на кадрах трёх сцен) и
  `npx playwright test e2e/ac-3.spec.ts` (Node и Chromium совпадают до 1e-9); UI-сценарии —
  `npx playwright test` (AC-22, AC-25, AC-26, AC-28, AC-29); локальный стенд без монет (настоящие
  coordinator, воркеры и Blender, подменная сеть Fiber) — `node apps/coordinator/scripts/dev-stand.ts`;
  метрики записи — `npm run metrics`. Живые сценарии против стенда (порты печатает `dev-stand.ts`):
  `E2E_BASE_URL=<coordinator> npm run test:e2e` (AC-7…AC-12, AC-15, AC-21; AC-17 — с
  `E2E_REPLAY_DIR=<каталог записей coordinator>`) и `E2E_BASE_URL=<Studio> npx playwright test
  e2e/ac-23.spec.ts e2e/ac-24.spec.ts --workers=1`.
- Демо на живом стенде (половина unwinned): стенд — `infra/docker-compose.yml` на одном сервере: пять нод
  `fnn v0.10.1` на Pudge, coordinator, три воркера с Blender 4.5 и Studio за Caddy; наружу открыт только 443.
  Запуск с нуля — `docs/modules/infra.md` («Запуск на сервере»), каналы — `docs/modules/infra-channels.md`.
  Адрес стенда — в bd (framemesh-wisp-upj), в README появится к сдаче. Демо M1: открыть адрес стенда, сцена
  `neon-fiber-crystal`, 10 кадров, Start — таймлайн из 10 расшифрованных кадров, каждый оплачен через Hub
  (комиссия 5 %). Приёмка против стенда: `E2E_BASE_URL=https://<адрес стенда> CKB_RPC_URL=https://testnet.ckb.dev/
  npm run test:e2e` (AC-7…AC-13, AC-15, AC-16, AC-21). Состояние на 14.12 22:45Z: стенд на `c3efd3e`, L1 включён;
  AC-7 и AC-8 против публичного адреса зелёные (джоб из 10 кадров — 46 с), запись джоба в каталоге Replay —
  с `output.zip` и `output.mp4`.
- Новые допущения: A-6…A-9 (эталон 16 spp + OIDN и пороги; upscale ×3 и сцена `neon` для AC-11;
  сцены 384×216; `max_fee_rate`)
- Отчёт арх-аудита (naezo, 14.12): границы на main соблюдены (`npm run arch` зелёный; в worktree без своего
  `node_modules` правила импортов `@framemesh/*` слепы — framemesh-920.63), публичный API protocol совпадает
  с контрактом. Расхождения: coordinator не сверяет `aad` (framemesh-920.59), нет `contracts/fnn-rpc.md`
  (framemesh-920.61), `node:http` вместо Fastify без ADR (framemesh-920.62). Документы обновлены (PR #88).
  Закрыто 14.12: контракт `contracts/fnn-rpc.md` (#130), ADR-0016 (#131).

## M2: Атаки и CB, пауза, L1, загрузка, песочница — status: active (код в main; L1 на стенде Pudge включает unwinned)

- Эпик: framemesh-hez (срок 2026-12-16 18:00Z)
- Сценарии: AC-5, AC-6, AC-9…AC-15, AC-19…AC-22, AC-24, AC-25.
- Критерии демо: три атаки на W2 ловятся CB и видны в UI; Pause/Resume/Cancel; anchor на L1; загрузка
  `.blend` в песочнице.
- Как запустить демо (половина naezo; песочница, L1 и стенд — `docs/modules/coordinator*.md`, `infra/README.md`):
  руками в Studio (стенд Pudge или `node apps/coordinator/scripts/dev-stand.ts`): Start → после первого кадра
  кнопка Inject Rogue Worker (`wrong_key`, `garbage`, `upscale`) → баннер Circuit Breaker с причиной, W2
  отрезан, кадр переназначен, джоб доходит до конца; Pause — 10 с без оплат, Resume, Cancel; после `done` —
  Anchor → ссылка на Pudge Explorer (нужен L1: без ключа coordinator маршрут отвечает 503); Upload — свой `.blend`.
  Автоматом: `E2E_BASE_URL=<Studio> npx playwright test e2e/ac-24.spec.ts --workers=1` (AC-24);
  `E2E_BASE_URL=<coordinator> CKB_RPC_URL=<RPC Pudge> npm run test:e2e` (AC-9…AC-13, AC-15, AC-21; AC-13
  без L1 на стенде помечается пропущенным); без стенда — `npx playwright test e2e/ac-22.spec.ts
  e2e/ac-25.spec.ts` (до оплаты только шифротекст; расхождение вердиктов видно) и `npx vitest run`
  (AC-5, AC-6, AC-19, AC-20 — тесты coordinator и worker). AC-14 (Stake Cells) — свидетельство со стенда в
  framemesh-920.25: адреса воркеров наружу не публикуются.
- Новые допущения: A-10 (ключ coordinator файлом)
- Отчёт арх-аудита: общий с M3, см. ниже.

## M3: Replay, /guide, add-on, метрики, ребаланс, вёрстка — status: active (код-фриз 17.12 20:00Z)

- Эпик: framemesh-ykp (срок 2026-12-17 20:00Z, код-фриз)
- Сценарии: AC-16…AC-18, AC-23, AC-26…AC-30.
- Критерии демо: Replay без backend с настоящей криптой; `/guide`; add-on; метрики на 30 кадрах;
  ребаланс; прогон на чистом clone.
- Как запустить демо (половина naezo; ребаланс и стенд к судейству — framemesh-ykp.4, unwinned):
  Replay — `npm ci && npm run dev -w @framemesh/web`, `/?mode=replay` (расшифровка и проверка идут в
  браузере, запросов к API нет); `/guide` — путь судьи и таблица метрик записи; add-on —
  `addon/framemesh_addon.py` (Blender 4.5: Install from Disk, адрес coordinator, Render on FrameMesh;
  `docs/modules/addon.md`); живой флоу —
  `E2E_BASE_URL=<Studio> npx playwright test e2e/ac-23.spec.ts --workers=1` (AC-23: первый кадр ≤ 5 с,
  мозаика → кадр, Inspector, MP4 и ZIP, Anchor); метрики на 30 кадрах —
  `E2E_BASE_URL=<coordinator> E2E_REPLAY_DIR=<каталог записей> npm run test:e2e` (AC-17; AC-16 — порты
  стека закрыты снаружи — только против публичного https-адреса) и
  `npm run metrics`; запись для Replay из прогона — `npm run export-replay -- <run>`; без стенда —
  `npx playwright test` (AC-26…AC-29) и `scripts/verify` на чистом clone (AC-31).
- Новые допущения: —
- Отчёт арх-аудита M2 и M3 (naezo, 14.12, база 8cc7cb8): границы соблюдены (`npm run arch`, 216 модулей;
  INV-3, INV-6, INV-9…INV-11 проверены запрещёнными импортами в копии — краснеют). Контракты совпадают с
  кодом в обе стороны: 12 HTTP-маршрутов и 2 WS coordinator, сообщения coordinator↔worker, поля ADR-0009,
  экспорты protocol; зависимости в пределах `deps.allow`; `.env.example` покрывает код; ключей в репо нет.
  Расхождения: тест AC-32 не видел переменные, читаемые через помощники конфигов (framemesh-ykp.15 — закрыто
  этим же PR); в запись Replay никто не кладёт `output.mp4`/`output.zip` (framemesh-ykp.16, unwinned);
  фейк в `apps/*/src` был доступен проду, а внешний пакет — чужому workspace (ADR-0013: INV-9 шире, новый
  INV-13); литералы контракта продублированы между модулями — список воркеров, шаблон `job_id`, режимы
  rogue, предел размера `.blend`, тип индекса Replay (framemesh-ykp.17, решение о protocol v0.2). Открыты с
  M1: framemesh-920.61, framemesh-920.62. Документы обновлены: ARCHITECTURE.md (модули, потоки «своя сцена»
  и «финал и anchor», ADR-0011/0013), `docs/modules/web.md`.
