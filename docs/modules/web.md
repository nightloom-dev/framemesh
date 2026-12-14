# Модуль web

- Владелец: naezo (см. OWNERS)
- Пути: apps/web/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0007, ADR-0005 (`verifyFrame` в браузере), ADR-0009 (`NetworkInfo.simulated`)

## Назначение

Браузерная студия: Live (WS + /api координатора) и Replay (запись `/replay/<run>/`), проверка кадров
в браузере. Без роутера и стейт-менеджера (ADR-0007).

## Публичный API

- `src/session.tsx` — `JobSessionProvider` (монтируется в `App.tsx` только вокруг студии, `/guide` без сессии и без `/api/network`) и `useJobSession()`:
  `{ mode: 'live'|'replay'; view: JobView; source: JobSource|null; network: NetworkInfo|null; jobId: string|null;
  run: string|null; totalFrames: number|null; price: Shannons|null; anchor: AnchorInfo|null; outputs: readonly string[]; selectedK: number|null; error: string|null; networkDown: boolean; startLive(jobId); startReplay(); select(k|null) }`.
  Live: network из `GET /api/network` при монтировании (сбой -> `networkDown`, повтор с ростом интервала 5, 10, 20, 30 с (запрос с таймаутом 8 с); значок «● Live · offline», сцены, загрузка и атаки выключены); `GET /api/jobs/:id` -> 404 (`isJobNotFound`; coordinator забыл джоб) — `watchLive` (source/live.ts: подписка WS + JobInfo) закрывает подписку (WS не переподключается), сессия ставит `jobNotFound` и `error` = `jobNotFoundMessage`; сцены доступны, кнопка «Start a new job» (`resetJob`, убирает `?job=`) и новый `startLive` убирают ошибку; `isNotFound` — в api.ts; обрыв, таймаут и 5xx — не 404, прежнее поведение; `startLive` подписывает на `/ws/jobs/:id` и пишет `?job=`
  (после перезагрузки подписка восстанавливается). Replay (`?mode=replay`): run = `?run=` или `default` из
  `/replay/index.json`; нет записи -> `error`, без падения; `?speed=` (0.1…100, по умолчанию 1, мусор -> 1) — множитель скорости Replay; `startReplay` проигрывает заново. `run` — имя записи Replay; `totalFrames`/`price` — `manifest.frames/price` (Replay) или `JobInfo.frames/price`
  (Live, `GET /api/jobs/:id`), `null`, пока не известны. `anchor` — из того же `JobInfo` (восстановление после перезагрузки); в Replay `manifest.json` читается один раз: из него и счётчики, и сеть; `outputs` — файлы результата записи (`mp4`, `zip`) из `/replay/index.json` (`outputs[<run>]`), запросов к `output.*` нет. Единственное место, где создаются `WebSocket` и запросы источников. Смена источника сбрасывает `view`, `selectedK`, `error`.
- `src/api.ts` — все запросы областей к /api: `postJson<T>(path, body?)`, `getJson<T>(path)` (объект -> JSON, FormData ->
  multipart; ошибки `ApiError.error`, 429, сеть -> `HttpError` (`status`) / `Error` с читаемым текстом),
  `createJob`, `sceneBody`, `uploadBody`, `validateBlend` (`MAX_BLEND_BYTES` из protocol), `explorerTxUrl` (только https, tx hex). Прямой `fetch` вне api.ts, session.tsx, source/, verify/, guide/ — нельзя.
- `src/format.ts` — `formatCkb`, `formatPaid(price, fee)`, `formatMs`, `formatMetric`, `shortHex`, `workerLabel` (W1…W3); форматирование только отсюда.
- `src/source/types.ts` — `checkHash`: `payment_hash` из события перед построением URL (Live и Replay) проверяется по `/^0x[0-9a-f]{64}$/`, иначе ошибка `bad payment_hash` (Studio: «cannot verify: bad payment_hash»), запрос не уходит.
- `src/session-logic.ts` — чистые функции: `parseSessionQuery` (`?job=` не по `JOB_ID_RE` -> джоб не выбран, `badJob` + текст ошибки; `live.ts` кодирует id в путях), `badIdMessage` (текст для негодных `?run=` и `?job=`), `resolveRun` (имя записи из `?run=` и `default` проверяется по `JOB_ID_RE` из protocol, иначе `null` — «записи нет»), `replayBase`, `withJob`.
- `src/source/` — `JobSource`, `createLiveSource`, `createReplaySource` (ещё `manifest()`, `outputs()`), `fetchReplayIndex`
  (`/replay/index.json` → `ReplayIndexResult`: `{index}` с `ReplayIndex` из protocol, `{error}` или `null`; сессия делает один запрос на загрузку, `/guide` — свой), `eventLines`.
  `src/state/job.ts` — `jobReducer`, `JobView`.
- `src/verify/` — проверка кадров в браузере, единственное место вызова `verifyFrame`: `useFrameVerification()`
  (зовёт Timeline, один раз; blob и refs — через `JobSource`, refs только у оплаченной попытки),
  `useFrameCheck(payment_hash)` → `FrameCheck {blob, refs, result, error}`, `useCheckVersion()`; кэш `checkStore`
  по `payment_hash` живёт между проигрываниями. Чистые функции ячеек, прогресса и платёжного лога — `verify/logic.ts`.
- `src/guide/` — страница `/guide` (в том числе блок `addon-steps`: шаги add-on с `window.location.origin`): `loadDefaultMetrics` (`/replay/index.json` → `metrics.jsonl` записи по
  умолчанию), сводка — `summarizeMetrics` из protocol, отметки шагов — `localStorage`.
- Области (`src/ui/<Имя>.tsx` + `<имя>.css` рядом), каждая читает `useJobSession()`; чистая логика и запросы области —
  `src/ui/<имя>.ts` (`anchor`, `channel`, `controls`, `inspector`, `rogue`), запросы только через `api.ts`:

| Компонент | data-testid | Заметка |
| --- | --- | --- |
| TopologyBar | topology-bar | |
| ScenePicker | scene-picker | |
| Timeline | timeline | |
| PaymentLog | payment-log | |
| Inspector | inspector | |
| RoguePanel | rogue-panel | |
| JobControls | job-controls | сразу после TopologyBar в `.studio` (на мобильной ширине сверху) |
| JobOutput | job-output | финал: видео/ZIP/anchor |
| CbBanner | cb-banner | над сеткой `.studio` |

## Образ

`apps/web/Dockerfile` (контекст — корень репо): этап Node 22 собирает `npm run build -w @framemesh/web` (в `dist`: Studio,
запись Replay из `public/replay`, `framemesh_addon.py` из `addon/`), этап `caddy:2-alpine` раздаёт `dist` на :80
(`apps/web/Caddyfile`: `try_files` на `index.html`, без TLS, без admin API). `/api` и `/ws` проксирует Caddy стенда.
Запуск от uid 10001, HEALTHCHECK — wget на `/`. `/replay/*`, `/assets/*` и `*.py` — только файлы (нет файла — 404),
остальные пути без файла — `index.html`. Кэш: `/assets/*` — `public, max-age=31536000, immutable` (имена с хэшем Vite),
`/replay/*`, `*.py`, `index.html` и фолбэк — `no-cache`. `persist_config off` и `storage_clean_interval off` — чтобы Caddy
не писал на read-only ФС.

## Зависит от

`@framemesh/protocol`, react, react-dom.

## Заметки для воркера

- Наполняй только свой файл компонента и свой css; `App.tsx` и `session.tsx` не правь. Нужно новое поле сессии —
  сообщение лиду, не правка.
- Позиции областей в grid (`.area-<testid>`) заданы в `styles.css`; класс области в css компонента — `.<testid>`.
- Время в тестах — фейковые таймеры. Replay без записи — `error`, не исключение.
