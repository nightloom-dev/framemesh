# Вехи

Веха = вертикальный срез, который можно запустить и посмотреть. Текущая — с `status: active`.
Статусы: planned · active · demo (ждёт гейтов) · done. Гейты выключены (хакатон): демо — сообщением
`to:human`. Сроки и деление — `docs/spec/PHASE0.md` §2, §6.

## M0: Монорепо, контракт v0, пробы, compose — status: done (половина naezo закрыта 13.12; пробы unwinned — 14.12: framemesh-f9q.7, .8, .9, .11)

- Эпик: framemesh-f9q (срок 2026-12-14 06:00Z)
- Гейты: нет (`gates = false`)
- Цель: корень монорепо, контракт `protocol` v0, пробы `fnn`/Blender/ccc и протокольные, compose 5 нод.
- Сценарии: AC-0.1, AC-0.2, AC-0.3.
- Критерии демо: `scripts/verify` зелёный на main локально и в CI; `contracts/protocol.md` и
  `contracts/fnn-rpc.md` согласованы лидами; заметки проб в `docs/architecture/contracts/`; допущения
  из `ASSUMPTIONS.md` показаны.
- Как запустить демо (половина naezo):
  `npm ci && scripts/verify` — зелёный гейт (AC-0.1); `npx vitest run packages/protocol` — фикстуры и
  крипта контракта (AC-0.3); `npx playwright test e2e/probe-m0.spec.ts` — пробы WebCrypto,
  `DecompressionStream`, `routeWebSocket`; `blender -b --factory-startup -t 2 --python addon/test_render.py`
  (Blender 4.5.17) — add-on против мока coordinator. Контракт: `docs/architecture/contracts/protocol.md`.
- Половина unwinned: пробы с замерами — `docs/modules/fnn-live.md` (живые ноды `fnn v0.10.1` на Pudge: каналы,
  платёж через Hub с 5 %, preimage; запросы и ответы нод — `packages/fnn/fixtures/live/`),
  `docs/modules/worker-blender-probe.md` (Blender 4.5.17), `docs/modules/coordinator-l1.md` (`ccc` на Pudge);
  `npx vitest run packages/fnn` — клиент против ответов живых нод; compose —
  `docker compose -f infra/docker-compose.yml --env-file <env> config -q` и
  `npx vitest run apps/coordinator/test/infra-compose.test.ts`.
- Новые допущения: A-1…A-5
- Отчёт арх-аудита: —

## M1: Один джоб насквозь на Pudge, кадры расшифровываются в Studio — status: done (15.12: приёмка на стенде Pudge зелёная; после сдачи: framemesh-920.12, .51, .65)

- Эпик: framemesh-920 (срок 2026-12-15 12:00Z)
- Сценарии: AC-1…AC-4, AC-7, AC-8, AC-31, AC-32.
- Критерии демо: джоб из 10 кадров на Pudge от Studio до расшифрованного таймлайна; верификатор на
  тест-векторах трёх сцен; чистый clone.
- Как запустить демо (половина naezo; живой стенд — следующий пункт):
  Replay без backend — `npm ci && npm run dev -w @framemesh/web`, открыть `/app/replay` (запись
  `pudge-1` — настоящий джоб на Pudge: 30 кадров, чужой ключ W2 на кадре 1, Circuit Breaker, переназначение,
  видео и ZIP; `?speed=20` — быстро; `/app/replay/synthetic` — синтетическая запись из тестов, 12 кадров);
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
  npm run test:e2e` (AC-7…AC-13, AC-15, AC-16, AC-21). Состояние на 15.12 07:15Z: стенд на `917daf9` (код продукта
  совпадает с main), L1 включён. Против публичного адреса зелёные: `npm run test:e2e` — 10 из 10 (AC-7…AC-13, AC-15,
  AC-16, AC-21; джоб из 10 кадров — 54 с, anchor в цепочке — 102 с), AC-17 с каталогом записей, и браузерные
  `e2e/ac-23.spec.ts`, `e2e/ac-24.spec.ts` — 6 из 6. Запись джоба в каталоге Replay — с `output.zip` и `output.mp4`.
- Новые допущения: A-6…A-9 (эталон 16 spp + OIDN и пороги; upscale ×3 и сцена `neon` для AC-11;
  сцены 384×216; `max_fee_rate`)
- Отчёт арх-аудита (naezo, 14.12): границы на main соблюдены (`npm run arch` зелёный; в worktree без своего
  `node_modules` правила импортов `@framemesh/*` слепы — framemesh-920.63), публичный API protocol совпадает
  с контрактом. Расхождения: coordinator не сверяет `aad` (framemesh-920.59), нет `contracts/fnn-rpc.md`
  (framemesh-920.61), `node:http` вместо Fastify без ADR (framemesh-920.62). Документы обновлены (PR #88).
  Закрыто 14.12: контракт `contracts/fnn-rpc.md` (#130), ADR-0016 (#131).

## M2: Атаки и CB, пауза, L1, загрузка, песочница — status: done (15.12: задачи закрыты, атаки, пауза и anchor на L1 проверены на стенде Pudge)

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

## M3: Replay, /guide, add-on, метрики, ребаланс, вёрстка — status: done (17.12: задачи закрыты, живой прогон на публичном стенде зелёный; после сдачи: framemesh-ykp.13, .32, .40)

- Эпик: framemesh-ykp (срок 2026-12-17 20:00Z, код-фриз)
- Сценарии: AC-16…AC-18, AC-23, AC-26…AC-30, AC-33.
- Критерии демо: Replay без backend с настоящей криптой; `/guide`; add-on; метрики на 30 кадрах;
  ребаланс; прогон на чистом clone.
- Как запустить демо (половина naezo; ребаланс и стенд к судейству — следующий пункт):
  сайт (ADR-0021, 16.12) — лендинг `/`, приложение `/app` (Overview, New render `/app/new`, Renders, страница
  джоба `/app/renders/<id>`, Network, Add-on) и `/guide`; входа нет (аккаунт «Demo artist · simulated»), старые
  ссылки `/?mode=replay` и `/?job=<id>` переводятся на новые адреса;
  Replay — `npm ci && npm run dev -w @framemesh/web`, `/app/replay` (расшифровка и проверка идут в
  браузере, запросов к API нет); `/guide` — путь судьи и таблица метрик записи; add-on —
  `addon/framemesh_addon.py` (Blender 4.5: Install from Disk, адрес coordinator, Render on FrameMesh;
  `docs/modules/addon.md`); живой флоу —
  `E2E_BASE_URL=<Studio> npx playwright test e2e/ac-23.spec.ts --workers=1` (AC-23: первый кадр ≤ 5 с,
  мозаика → кадр, Inspector, MP4 и ZIP, Anchor); метрики на 30 кадрах —
  `E2E_BASE_URL=<coordinator> E2E_REPLAY_DIR=<каталог записей> npm run test:e2e` (AC-17; AC-16 — порты
  стека закрыты снаружи — только против публичного https-адреса) и
  `npm run metrics`; запись для Replay из прогона — `npm run export-replay -- <run>`; без стенда —
  `npx playwright test` (AC-26…AC-29) и `scripts/verify` на чистом clone (AC-31).
- Половина unwinned (framemesh-ykp.4): ребаланс — обратные платежи W → Hub → Artist, помечен как сервис стенда
  (SPEC §11). Руками, пока нет джобов: `dc --profile setup run --rm channels node packages/fnn/scripts/rebalance.ts
  --dry-run` (без флага — платит; `dc` и порог `ARTIST_MIN_BALANCE_SHANNONS` — `infra/README.md`); сам, по таймеру
  coordinator — `REBALANCE_INTERVAL_MS` (на стенде выключен). Вживую 14.12: остаток Artist 748,64 → 885,93 CKB тремя
  платежами. Метрики на 30 кадрах со стенда (AC-17, 15.12): Render p50 8,4 с / p95 9,7 с; Encrypt 1 / 4 мс;
  Payment 540 / 564 мс; Verify 43 / 113 мс; 30 из 30. Пять вкладок на одном джобе (15.12): у всех один и тот же
  поток из 55 событий, поздние получают историю. Запись Replay со стенда `pudge-1` (15.12, 30 кадров,
  атака `wrong_key`, 11 МБ с видео и ZIP) — запись по умолчанию; запас по порогам в ней: SSIM ≥ 0,878 (порог 0,75),
  тайл ≥ 0,9957 (0,95), отношение Лапласа ≥ 0,998 (0,5).
- Новые допущения: A-13 (SPEC §9.1 описывает один экран; сайт разложен на страницы по ADR-0021 — решение человека naezo 16.12).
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
- Отчёт финального арх-аудита M3 (naezo, 15.12 17:18Z, дельта 8cc7cb8..d2ccf71 — 49 коммитов): границы
  соблюдены (`npm run arch`, 229 модулей; манифесты и `deps.allow` не менялись). Контракты совпадают с кодом:
  маршруты coordinator, сообщения coordinator↔worker, формат записи Replay (`index.json` = `ReplayIndex`),
  `.env.example`; константы ADR-0015 в `src/` coordinator, worker и fnn берутся из protocol. Перевод по ADR-0017
  смысл не менял (идентификаторы и числа сверены). Расхождения: копия списка ролей в
  `apps/web/src/ui/TopologyBar.tsx` и `scripts/verify-e2e.ts` (ADR-0015; исправлено этим же PR); POST-запросы web
  и `metrics.jsonl` на `/guide` без срока, текст «25 MB» мимо `MAX_BLEND_BYTES` (framemesh-ykp.39);
  ARCHITECTURE.md и `docs/modules/web.md` отставали от кода (обновлены: ребаланс в fnn и таймер coordinator,
  `output.*` в записи Replay, слой источников и хранилище проверок); `docs/modules/_template.md` и
  `contracts/README.md` переведены. Предложение: правило «запрос web идёт только через `withTimeout`» нарушено
  в третий раз — инвариант с машинной проверкой (ADR-0019, после framemesh-ykp.39). Не переведены (половина
  unwinned, согласовано): `contracts/fnn-rpc.md` и 21 заметка модулей; три у предела 8000 символов
  (`coordinator-http`, `worker-blender`, `infra`). framemesh-920.61 и framemesh-920.62 закрыты.
- Дельта к арх-аудиту M3 (naezo, 17.12 15:30Z, d2ccf71..7b33e78 — 19 коммитов: структура сайта по ADR-0021,
  тема и страница джоба, #179 и #180): границы соблюдены (`npm run arch`, 279 модулей); манифесты и `deps.allow`
  не менялись. Новых маршрутов coordinator web не использует (те же `/api/jobs`, `/api/frames`, `/api/network`,
  `/api/demo/rogue`, `/ws/jobs`, `/replay`); в контрактах — только перевод по ADR-0017 (`contracts/README.md`,
  `fnn-rpc.md`). Новый INV-14 (ADR-0019: `fetch` в web только в перечисленных файлах и со сроком) — с машинной
  проверкой `apps/web/src/requests.arch.test.ts`. ARCHITECTURE.md, `docs/modules/web.md` и `web-site.md` описывают
  страницы, оболочку и маршруты. Расхождений нет.

## Приёмка: чем подтверждён каждый сценарий (на 17.12 15:30Z)

«verify» — шаг `scripts/verify` (локально и в CI на каждом PR); «стенд» — публичный стенд Pudge, настоящие
платежи Fiber и L1; дата — последний зелёный прогон.

| Сценарии | Чем подтверждены |
| --- | --- |
| AC-0.1, AC-31, AC-32 | verify и CI: гейт, сборка на чистом clone, gitleaks, тест переменных окружения |
| AC-0.2, AC-0.3, AC-1, AC-2, AC-4, AC-5, AC-6 | verify: юнит-тесты `packages/fnn`, `packages/protocol`, coordinator |
| AC-3, AC-22, AC-25…AC-29, AC-33 | verify: Playwright (`e2e/ac-*.spec.ts`), Replay — на записи настоящего джоба `pudge-1` |
| AC-7…AC-13, AC-15, AC-16, AC-21 | стенд: `npm run test:e2e`, 10 из 10 (unwinned, 15.12 07:13Z); AC-7, AC-13, AC-16 повторно (naezo, 15.12 13:51Z) |
| AC-14 | стенд, руками: повторный `register-workers` и ячейки под lock воркеров (unwinned, 14.12 17:13Z, framemesh-920.25); автоматического сценария нет — адреса воркеров наружу не публикуются |
| AC-17 | стенд: `npm run test:e2e` с каталогом записей, 30 из 30 (unwinned, 15.12 05:28Z); таблица — `npm run metrics` и `/guide` |
| AC-18 | стенд, руками: три обратных платежа, остаток Artist 748,64 → 885,93 CKB (unwinned, 14.12 23:12Z); таймер — юнит-тесты; живого автоматического сценария нет |
| AC-19, AC-20 | verify: юнит-тесты argv и срока рендера; пробы с настоящим Blender — `apps/worker/src/blender.probe.ts`; лимиты контейнеров — `infra/docker-compose.yml`; запрет сети из контейнера воркера на стенде отдельным свидетельством не записан |
| AC-23, AC-24 | стенд: Playwright в настоящем браузере на страницах сайта (ADR-0021), 6 из 6 вместе с Anchor на L1 — сборка стенда d782d94 (naezo, 17.12 15:28Z); до перехода на страницы — 6 из 6 (unwinned, 15.12 07:04Z; naezo, 15.12 13:48Z) |
| AC-30 | руками: add-on из main в Blender 4.5 против стенда — 6 кадров скачаны за 19 с (naezo, 14.12); CI-джоб с Blender — регистрация панели и оператор против подменного coordinator |

