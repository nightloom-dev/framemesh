# Фаза 0 и старт: FrameMesh

Задание лидам `naezo` и `unwinned` от человека. ТЗ сведено: `docs/spec/{SPEC,BRIEF,INDEX,ACCEPTANCE,CONFLICTS}.md`,
исходники — `docs/spec/sources/`. Читать BRIEF, дальше — разделы по INDEX. Исходные допущения стоят в SPEC
с пометкой «(допущение)»; в `ASSUMPTIONS.md` — только новые.

## 1. Модули и OWNERS

`verify` считает чужим любой путь под путём соседа, поэтому пути не вкладываются: клиент `fnn` — отдельный
пакет `packages/fnn`, а не папка в `protocol`. В `scripts/` лежат и файлы Longhaul (`verify`, `hydrate`,
`bd`, `land` — не трогать), поэтому наши скрипты перечислены пофайлово.

```
root         naezo  package.json tsconfig.base.json eslint.config.js .github/ .longhaul/verify.toml
protocol     naezo  packages/protocol/
web          naezo  apps/web/
addon        naezo  addon/
scenes       naezo  scenes/
acceptance   naezo  scripts/verify-e2e.ts scripts/metrics.ts scripts/export-replay.ts
fnn          unwinned  packages/fnn/
coordinator  unwinned  apps/coordinator/
worker       unwinned  apps/worker/
infra        unwinned  infra/ scripts/setup-channels.ts scripts/register-workers.ts scripts/rebalance.ts
```

Общие: `e2e/` (Playwright, пишет naezo), `docs/`, `package-lock.json`, `.env.example`, `README.md`.
`npm run …` для всех скриптов SPEC §3.2 naezo заводит в корневом `package.json` в M0. Номера ADR: naezo —
нечётные с 0003, unwinned — чётные с 0004.

## 2. Деление работы

Оценка — агент-часы (ач): сессии воркеров с ревью, без работы лида.

| # | Кусок | Модуль | Веха | ач |
| --- | --- | --- | --- | --- |
| N1 | Корень: workspaces, TS, lint, vitest, Playwright, `verify.toml`, CI | root | M0 | 3 |
| N2 | Контракт v0: типы SPEC §6, фикстуры, `aad`, blob, crypto, заглушка `verifyFrame` | protocol | M0 | 5 |
| N3 | Верификатор: PNG decode, SSIM, тайл, Laplacian (AC-2, AC-3) | protocol | M1 | 5 |
| N4 | Studio: WS, Topology Bar, сцены и upload, таймлайн, расшифровка; Replay-движок как мок | web | M1 | 10 |
| N5 | 3 демо-сцены, 1,5–3 с на кадр | scenes | M1 | 4 |
| N6 | Живой e2e: AC-7, AC-8 (M1), AC-9…AC-15 (M2) | acceptance | M1–M2 | 5 |
| N7 | Inspector, атаки, CB, тайлы рядом, Pause, балансы, финал, anchor | web | M2 | 8 |
| N8 | Playwright: AC-22…AC-29 | acceptance | M2–M3 | 4 |
| N9 | `/guide`, таблица SPEC §11, `export-replay.ts`, Replay без backend | web, acceptance | M3 | 5 |
| N10 | Add-on (AC-30) | addon | M3 | 4 |
| N11 | Полировка UI, калибровка порогов по записи, `metrics.ts` | web, protocol, acceptance | M3 | 5 |
| A1 | Проба `fnn` (п. 5), клиент `packages/fnn`, `fnn-rpc.md`, фикстуры | fnn | M0 | 4 |
| A2 | Пробы Blender и `@ckb-ccc/ccc` (п. 5) | worker, coordinator | M0 | 2 |
| A3 | Compose: 5 нод, сети SPEC §3.3, Caddy, healthcheck, деплой | infra | M0–M1 | 6 |
| A4 | `setup-channels.ts`, `network.json` | infra | M1 | 3 |
| A5 | Воркер: WS, Blender-раннер, AES-GCM, `new_invoice`, `PUT` blob | worker | M1 | 6 |
| A6 | Coordinator: джобы, очередь, lock, HTTP, WS, история событий | coordinator | M1–M2 | 7 |
| A7 | Эталоны и тайлы | coordinator | M1 | 3 |
| A8 | artist-agent: проверки инвойса, оплата, вердикт (AC-4) | coordinator | M1 | 4 |
| A9 | CB, бан, новый тайл, Pause/Resume/Cancel (AC-5, AC-6) | coordinator | M2 | 3 |
| A10 | Атаки воркера; песочница и загрузка `.blend` (AC-19…AC-21) | worker, coordinator | M2 | 5 |
| A11 | L1: `register-workers.ts`, anchor и их очередь | infra, coordinator | M2 | 5 |
| A12 | Replay-запись, `metrics.jsonl`, health, network, `output.zip/mp4` | coordinator | M1–M2 | 6 |
| A13 | Ребаланс; стенд к судейству: 30 кадров, Replay, 5 вкладок, чистый clone | infra | M3 | 3 |

| Половина | M0 | M1 | M2 | M3 | Итого |
| --- | --- | --- | --- | --- | --- |
| naezo: root, protocol, web, addon, scenes, acceptance | 8 | 20 | 14 | 16 | **58** |
| unwinned: fnn, coordinator, worker, infra | 9 | 27 | 18 | 3 | **57** |

По образцу прошлого проекта (naezo — фронт и общее, unwinned — бэкенд и инфра) выходило 47 против 68. naezo
забрал куски, которые касаются сервера только через контракт: демо-сцены (N5), живой e2e (N6), `metrics.ts`
и экспорт Replay. Граница: **naezo — всё, что видит человек, контракт и независимая приёмка** (e2e пишет не
тот, кто делает сервер); **unwinned — всё, что на сервере двигает деньги и пиксели**: ноды, каналы, воркеры,
Blender, coordinator с artist-agent и L1. Стыки — HTTP и WS coordinator, blob, `network.json`, `replays/<run>/`;
их типы — в `protocol`. Перекос по вехам намеренный: путь unwinned критичный, лёгкий M3 — запас на сюрпризы
`fnn` и Pudge; не понадобится — unwinned берёт баги из e2e.

## 3. Контракт `packages/protocol`

Владелец — naezo. Изменение экспортов (типы API, WS и воркера, blob, `aad`, причины FAIL, сигнатура
`verifyFrame`, типы Replay и метрик) — ADR naezo и approve unwinned в PR; unwinned просит правку задачей на naezo.
Внутренности (SSIM, декодер) — без approve, если сигнатуры и тест-векторы те же. `packages/fnn` — unwinned,
типы зеркалят `docs/architecture/contracts/fnn-rpc.md`.

## 4. Параллельный старт

Первые 3–4 часа M0 naezo выпускает protocol v0: типы SPEC §6.1–6.3, JSON-фикстуры на каждое событие и DTO,
`encodeAad`, `encryptFrame`/`decryptFrame`, `verifyFrame` с настоящим уровнем 0 и заглушкой уровней 1–2.
unwinned в это время делает пробы и compose, им контракт не нужен. Дальше:
- web мокает coordinator движком Replay на синтетической записи (события из фикстур, настоящие шифротексты
  от `protocol`); на живой стенд — когда зелёный AC-8 (конец M1);
- acceptance пишет e2e по фикстурам со `skip`, снимает его, когда зелёный AC-7;
- coordinator работает с заглушкой верификатора до мержа N3, с тестовой сценой из пробы до мержа N5, в unit —
  с фейковым `fnn` на фикстурах пробы;
- add-on сразу против живого стенда (M3).

## 5. M0 (до 14.12 06:00 UTC)

**naezo:** N1, N2. Пробы: одинаковые AES-GCM и SHA-256 в Node 22 и Chromium; чистый JS PNG-декодер (ADR,
`deps.allow`); регистрация панели add-on в `blender -b` версии, которую фиксирует unwinned; `routeWebSocket` в
Playwright (для AC-25). Итоги — ADR и `docs/architecture/contracts/protocol.md`.

**unwinned:**
- `fnn v0.10.1` (релиз `nervosnetwork/fiber`, сверить checksum), 2–3 ноды на Pudge. Вызвать каждый RPC
  SPEC §2.3: `node_info`, `connect_peer`, `list_peers`, `open_channel` (`accept_channel`, если нужен),
  `list_channels`, `update_channel`, `new_invoice` с `payment_preimage` и `sha256`, `parse_invoice`,
  `send_payment` через хоп с комиссией, `get_payment`. Запросы и ответы — в `fnn-rpc.md` и фикстуры. Ответить:
  числа hex? есть ли в инвойсе ключ получателя? есть ли `payment_preimage` в `get_payment`? берёт ли Hub
  50000 ppm? принимает ли нода канал сама? минимальная сумма канала?
- Blender: зафиксировать версию 4.x (официальный tarball); флаги и порядок SPEC §8.1; совпадает ли border-тайл
  с кропом полного рендера (CPU, тот же seed, denoise off); время кадра; блокировка autoexec → `blender.md`.
- `@ckb-ccc/ccc`: ячейка с data, Type ID, пересоздание, `get_transaction`, комиссии и capacity → `l1.md`.
- Compose с 5 нодами и сетями (каналы — в M1). Людям — адреса нод и coordinator для пополнения, без ключей.

Done M0: AC-0.1–AC-0.3, заметки трёх проб в `docs/architecture/contracts/`, сообщение людям.

## 6. Вехи

| Веха | Срок (UTC) | Суть | Приёмка |
| --- | --- | --- | --- |
| M0 | 14.12 06:00 | монорепо, контракт v0, пробы, compose | AC-0.1–AC-0.3 |
| M1 | 15.12 12:00 | один джоб насквозь на Pudge, кадры расшифровываются в Studio | AC-1…AC-4, AC-7, AC-8, AC-31, AC-32 |
| M2 | 16.12 18:00 | атаки и CB, пауза, L1, загрузка, песочница | AC-5, AC-6, AC-9…AC-15, AC-19…AC-22, AC-24, AC-25 |
| M3 | 17.12 20:00, фриз | Replay, `/guide`, add-on, метрики, ребаланс, вёрстка | AC-16…AC-18, AC-23, AC-26…AC-30 |

После фриза — только багфиксы; люди до 18.12 23:59 — видео, README, бизнес-тексты, CKBoost. Режим хакатона:
`gates = false`, вехи подряд, демо — сообщением `to:human`. Нужно что-то от людей или соседа — задачу в
`blocked` с сообщением и дальше, против мока контракта.

## 7. Нужно от людей до конца M0

1. VPS для стенда (ориентир 8 vCPU, 16 ГБ), домен, ssh для unwinned; подтвердить, что это не `longhaul-vps`.
2. Тестовые CKB с Pudge Faucet на адреса от unwinned, ориентир ~5000 CKB (каналы, стейки, Reputation Cell,
   комиссии); уточнится пробой.
3. Подтвердить решения `CONFLICTS.md`, OWNERS и деление, цену 0,15 CKB, английский UI, отказ от USD.
4. Репозиторий (приватный — ок) и доступ судьям к сдаче.
