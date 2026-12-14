# Модуль web

- Владелец: naezo (см. OWNERS)
- Пути: apps/web/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0007

## Назначение

Браузерная студия: Live (WS + /api координатора) и Replay (запись `/replay/<run>/`), проверка кадров
в браузере. Без роутера и стейт-менеджера (ADR-0007).

## Публичный API

- `src/session.tsx` — `JobSessionProvider` (монтируется в `App.tsx` только вокруг студии, `/guide` без сессии и без `/api/network`) и `useJobSession()`:
  `{ mode: 'live'|'replay'; view: JobView; source: JobSource|null; network: NetworkInfo|null; jobId: string|null;
  run: string|null; totalFrames: number|null; price: Shannons|null; selectedK: number|null; error: string|null; startLive(jobId); startReplay(); select(k|null) }`.
  Live: network из `GET /api/network` при монтировании; `startLive` подписывает на `/ws/jobs/:id` и пишет `?job=`
  (после перезагрузки подписка восстанавливается). Replay (`?mode=replay`): run = `?run=` или `default` из
  `/replay/index.json`; нет записи -> `error`, без падения; `?speed=` (0.1…100, по умолчанию 1, мусор -> 1) — множитель скорости Replay; `startReplay` проигрывает заново. `run` — имя записи Replay; `totalFrames`/`price` — `manifest.frames/price` (Replay) или `JobInfo.frames/price`
  (Live, `GET /api/jobs/:id`), `null`, пока не известны. Единственное место, где создаются `WebSocket` и запросы источников. Смена источника сбрасывает `view`, `selectedK`, `error`.
- `src/api.ts` — все запросы областей к /api: `postJson<T>(path, body?)`, `getJson<T>(path)` (объект -> JSON, FormData ->
  multipart; ошибки `ApiError.error`, 429, сеть -> `HttpError` (`status`) / `Error` с читаемым текстом), `fileExists` (HEAD),
  `createJob`, `validateBlend`, `explorerTxUrl` (только https, tx hex). Прямой `fetch` вне api.ts, session.tsx, source/, verify/, guide/ — нельзя.
- `src/format.ts` — `formatCkb`, `formatPaid(price, fee)`, `formatMs`, `formatMetric`, `shortHex`, `workerLabel` (W1…W3); форматирование только отсюда.
- `src/session-logic.ts` — чистые функции: `parseSessionQuery`, `resolveRun`, `replayBase`, `withJob`.
- `src/source/` — `JobSource`, `createLiveSource`, `createReplaySource`. `src/state/job.ts` — `jobReducer`, `JobView`.
- Области (`src/ui/<Имя>.tsx` + `<имя>.css` рядом), каждая читает `useJobSession()`:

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

## Зависит от

`@framemesh/protocol`, react, react-dom.

## Заметки для воркера

- Наполняй только свой файл компонента и свой css; `App.tsx` и `session.tsx` не правь. Нужно новое поле сессии —
  сообщение лиду, не правка.
- Позиции областей в grid (`.area-<testid>`) заданы в `styles.css`; класс области в css компонента — `.<testid>`.
- Время в тестах — фейковые таймеры. Replay без записи — `error`, не исключение.
