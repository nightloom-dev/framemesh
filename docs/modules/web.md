# Module web

- Owner: naezo (see OWNERS)
- Paths: apps/web/
- Contracts: docs/architecture/contracts/protocol.md
- Related ADRs: ADR-0007, ADR-0005 (`verifyFrame` in the browser), ADR-0009 (`NetworkInfo.simulated`), ADR-0015 (shared constants), ADR-0019 (deadlines)

## Purpose

Browser studio: Live (WS + `/api`), Replay (`/replay/<run>/`), frame verification in the browser. No router and no state manager (ADR-0007).

## Public API

- `src/session.tsx` — `JobSessionProvider` (mounted in `App.tsx` only around the studio; `/guide` has no session and no `/api/network`) and `useJobSession()`:
  `{ mode: 'live'|'replay'; view: JobView; source: JobSource|null; network: NetworkInfo|null; jobId: string|null;
  run: string|null; totalFrames: number|null; price: Shannons|null; anchor: AnchorInfo|null; outputs: readonly string[]; selectedK: number|null; error: string|null; networkDown: boolean; jobNotFound: boolean; startLive(jobId); resetJob(); startReplay(); select(k|null) }`.
  Live: `network` comes from `GET /api/network` on mount (failure -> `networkDown`, retry with growing interval 5, 10, 20, 30 s (request timeout 8 s); the "● Live · offline" badge is shown, scenes, upload and attacks are disabled); `GET /api/jobs/:id` -> 404 (`isNotFound`, api.ts) — `watchLive` (source/live.ts: WS subscription + JobInfo) closes the subscription (the WS does not reconnect), the session sets `jobNotFound` and `error` = `jobNotFoundMessage`; scenes stay available, the "Start a new job" button (`resetJob`, removes `?job=`) and a new `startLive` clear the error; `startLive` subscribes to `/ws/jobs/:id` and writes `?job=`
  (after a reload the subscription is restored). Replay (`?mode=replay`): run = `?run=` or `default` from
  `/replay/index.json`; no recording -> `error`, no crash; `?speed=` (0.1…100, default 1, garbage -> 1) is the Replay speed; `startReplay` plays again. `run` is the Replay recording name; `totalFrames`/`price` are `manifest.frames/price` (Replay) or `JobInfo.frames/price`
  (Live, `GET /api/jobs/:id`), `null` until known. `anchor` comes from the same `JobInfo` (restored after a reload); in Replay `manifest.json` is read once: counters and network both come from it; `outputs` are the recording's result files (`mp4`, `zip`) from `/replay/index.json` (`outputs[<run>]`), no requests to `output.*`. The only place that creates `WebSocket` and source requests. A change of source resets `view`, `selectedK`, `error`.
- `src/api.ts` — all area requests to /api: `postJson<T>(path, body?, timeoutMs?)` (30 s, FormData `UPLOAD_TIMEOUT_MS` 5 min, anchor `ANCHOR_TIMEOUT_MS` 5 min: queued behind the previous anchor; no retry, text "No answer from the coordinator…"), `getJson<T>(path, signal?)` (object -> JSON, FormData ->
  multipart; errors `ApiError.error`, 429, network -> `HttpError` (`status`) / `Error` with a readable text),
  `createJob`, `sceneBody`, `uploadBody`, `validateBlend` (`MAX_BLEND_BYTES` from protocol), `explorerTxUrl` (https only, tx hex). `fetch` is allowed only in api.ts, session.tsx, source/*.ts, guide/guide.ts, always with a `signal` (INV-14).
- `src/format.ts` — `formatCkb`, `formatPaid(price, fee)`, `formatMs`, `formatMetric`, `shortHex`, `workerLabel` (W1…W3); formatting only from here.
- `src/source/types.ts` — `checkHash`: the event's `payment_hash` is checked against `/^0x[0-9a-f]{64}$/` before a URL is built (Live and Replay); otherwise the error is `bad payment_hash` (Studio: "cannot verify: bad payment_hash") and no request is sent. Also here: `withTimeout(ms, run, parent?)` (the one deadline wrapper in web: "request timed out", then abort; `parent` aborted -> `AbortedError`), `SOURCE_TIMEOUT_MS` (30 s for each blob and refs request, counted from the actual request start), `INFO_TIMEOUT_MS` (8 s for `/api/network` and JobInfo), `INFO_RETRY_MS` (5 s), `ok` (error text `<path>: HTTP <status>`, no host or query) and `createLimiter`: each source runs at most `MAX_CONCURRENT_REQUESTS` (4) blob/refs requests at once, FIFO.
- `src/session-logic.ts` — pure functions: `parseSessionQuery` (`?job=` not matching `JOB_ID_RE` -> no job selected, `badJob` + error text; `live.ts` encodes the id in paths), `badIdMessage` (text for bad `?run=` and `?job=`), `resolveRun` (the recording name from `?run=` and `default` is checked against `JOB_ID_RE` from protocol, else `null` — "no recording"), `metaFor`, `networkRetryMs`, `jobNotFoundMessage`, `replayBase`, `withJob`.
- `src/source/` — `JobSource`, `createLiveSource`, `createReplaySource` (also `manifest()`, `outputs()`), `fetchReplayIndex`
  (`/replay/index.json` → `ReplayIndexResult`: `{index}` (`ReplayIndex` from protocol), `{error}` or `null`; one request per load, `/guide` makes its own), `eventLines`.
  Timeouts: index and `manifest.json` 8 s, `events.jsonl` 30 s (a session error naming the file); `watchLive` retries a failed JobInfo once after `INFO_RETRY_MS` (not on 404); `pollAnchor` 8 s per poll, no new poll while one is pending. Unsubscribing a source aborts its in-flight and queued requests (`AbortedError`, shown nowhere).
  `src/state/job.ts` — `jobReducer`, `JobView`.
- `src/verify/` — frame verification in the browser, the only place that calls `verifyFrame`: `useFrameVerification()`
  (called once by Timeline; blob and refs come through `JobSource`, refs only for the paid attempt),
  `useFrameCheck(payment_hash)` → `FrameCheck {blob, refs, result, error}`, `useCheckVersion()`; `checkStore` (`verify/store.ts`)
  keys checks by `payment_hash`, each bound to the source that started it: a finished check or loaded blob serves any
  source, an unfinished, aborted or failed one is rerun by the next source; a successful step clears an
  earlier source's error. Pure functions for cells, progress and the payment log are in `verify/logic.ts`.
- `src/guide/` — the `/guide` page (including the `addon-steps` block: add-on steps with `window.location.origin`): `loadDefaultMetrics` (`/replay/index.json` → the default recording's `metrics.jsonl`, 30 s, then "Metrics unavailable"), the summary is `summarizeMetrics` from protocol, step marks are in `localStorage`.
- Areas (`src/ui/<Name>.tsx` + `<testid>.css` next to it), each reads `useJobSession()`; the area's pure logic and requests are in
  `src/ui/<name>.ts` (`anchor`, `channel`, `controls`, `inspector`, `rogue`), requests only through `api.ts`:

| Component | data-testid | Note |
| --- | --- | --- |
| TopologyBar | topology-bar | |
| ScenePicker | scene-picker | |
| Timeline | timeline | |
| PaymentLog | payment-log | |
| Inspector | inspector | |
| RoguePanel | rogue-panel | |
| JobControls | job-controls | right after TopologyBar in `.studio` (on top on a mobile width) |
| JobOutput | job-output | final: video/ZIP/anchor |
| CbBanner | cb-banner | above the `.studio` grid |

## Docker image

`apps/web/Dockerfile` (context is the repo root): a Node 22 stage runs `npm run build -w @framemesh/web` (`dist` holds the Studio,
the Replay recording from `public/replay`, `framemesh_addon.py` from `addon/`), a `caddy:2-alpine` stage serves `dist` on :80
(`apps/web/Caddyfile`: `try_files` to `index.html`, no TLS, no admin API). `/api` and `/ws` are proxied by the stand's Caddy.
Runs as uid 10001; HEALTHCHECK: wget `/`. `/replay/*`, `/assets/*` and `*.py` are files only (no file -> 404),
other paths without a file -> `index.html`. Cache: `/assets/*` `public, max-age=31536000, immutable`;
`/replay/*`, `*.py`, `index.html`, fallback `no-cache`. `persist_config off` and `storage_clean_interval off` keep Caddy
from writing to the read-only FS.

## Depends on

`@framemesh/protocol`, react, react-dom.

## Notes for the worker

- Fill only your component file and css; do not edit `App.tsx` and `session.tsx`. A new session field needs a message to the lead.
- Area positions in the grid (`.area-<testid>`) are set in `styles.css`; the area class in the component's css is `.<testid>`.
- Time in tests: fake timers. Replay without a recording is `error`, not an exception.
