# Module web-site

- Owner: naezo (see OWNERS)
- Paths: apps/web/
- Contracts: docs/architecture/contracts/protocol.md
- Related ADRs: ADR-0021 (site structure), ADR-0007, ADR-0019

## Purpose

The site around the job page: routes, navigation, the `/app/*` shell, the network provider, the render history and one file per page. Area components and the session are in web.md.

## Public API

- `src/routes.ts` (pure): `Route`, `matchRoute(pathname)` (unknown path -> `not-found`; `:id` and `:run` are one decoded segment, an id not matching `JOB_ID_RE` is kept: the job page shows `badIdMessage`), `renderHref(id)`, `replayHref(run?, speed?)`, `legacyRedirect(search)` (`?mode=replay[&run=][&speed=]` -> `/app/replay[/<run>][?speed=]`, a `run` not matching `JOB_ID_RE` is dropped; good `?job=` -> `/app/renders/<id>`, bad `?job=` -> `/app/renders`; else `null`).
- `src/nav.tsx`: `navigate(href)` (pushState, notify, scroll to top), `useRoute()` -> `{ route, search }`, `interceptLinks()` (one click handler on `document`: left button, no modifiers, same-origin `<a>` that opens in the same window and does not download, address known to `matchRoute`), `internalHref(ev, a, origin, here)` (the address to follow, or `null`: a link that differs from the current address only by `#anchor` is left to the browser, which scrolls itself) and `isCurrent(href, here)` (a click on the current address adds no history step, it only scrolls to top). Links stay plain `<a href>`. `App.tsx` only picks the page, replaces legacy links (`location.replace`) and mounts providers.
- `src/network.tsx`: `NetworkProvider({ enabled })`, `useNetwork()` -> `{ network, down }`; `pollNetwork(get, set)` requests `GET /api/network` through `api.ts` with the retry of `networkRetryMs`; the returned stop function aborts the request in flight (ADR-0019). Enabled on `/app/*` except `/app/replay*`; `/`, `/guide` and Replay send no request (AC-26). The only reader of `/api/network` in the product.
- `src/renders-history.ts` (pure): `loadRenders(storage)`, `addRender(storage, { job_id, scene, created_at })`, `removeRender(storage, job_id)`; key `framemesh.renders`, newest first, no repeated id, at most 50, broken JSON -> empty list. `scene` is a demo scene id or `upload`. The stand keeps no list; the Renders page says so.
- `src/format.ts`: `formatCkbShort`, `formatUtcMinute(iso)` ("2026-12-16 10:42Z"), `formatSize(bytes)`.
- `src/ui/channel.ts`: `artistChannel(network)` -> `{ channel, balance }`, the Artist→Hub channel and the Artist balance in it (shell, Overview, New render, `stripBalance`). `src/ui/topology.ts`: `ROLES`, the one list of node roles.
- `src/guide/metrics.ts`: `useDefaultMetrics()` (the default recording's metrics, one request per mount), `Metrics`, `metricsNote(m)` (loading, none, error text); used by Guide and Landing.

## Shell

`src/shell/AppShell.tsx` + `shell.css`, on `/app/*` (`data-testid`): `app-nav` with `nav-overview`, `nav-new`, `nav-renders`, `nav-network`, `nav-addon`, `nav-guide` (`aria-current="page"` on the current one; Renders covers a job and Replay); on top the brand, `mode-badge` with `network-badge` (`Replay` on `/app/replay*`), `artist-balance` (`artistChannel`, `—` without network, hidden in Replay) and `account` ("Demo artist · simulated" and the Artist node id, not shown in Replay). Under 900 px the menu is rows above the content (wraps, all items visible). `SiteHeader` (`site-header`) is the header of `/`, `/guide` and Not found: brand, Guide, Launch app.

## Theme

`src/styles.css`: dark Radix Colors scales (values copied, no package — ADR-0007) and the roles built on them (`--bg`, `--panel`, `--fill`, `--border`, `--border-control`, `--text`, `--muted`, `--accent`, `--ok`, `--danger`, …). Area and page css use roles only: no hex, no scale steps. Status colour marks a deviation (a failed frame, a cut-off worker), not the norm; blue is for focus and selection. `.num` is tabular figures in the body font; monospace (`--mono`) is for hashes and addresses. One main action per screen: `button.primary` / `a.button.primary`.

## Pages

Each page is `src/pages/<Name>.tsx` + `<name>.css`; the root is `<main data-testid="page-<name>">` with an `<h1>`. `StandOffline` (`stand-offline`: "Live stand is offline" and a link to the recording) is shared.

### Landing
`/`, `page-landing`. `launch-app` (`/app`), `watch-replay` (`/app/replay`), `landing-metrics` (`useDefaultMetrics`; states: loading, none, error, table), sections `#how`, `#pricing`, `#addon`.

### Overview
`/app`, `page-overview`. `stand-state` (checking / network kind), `artist-channel` (balance and capacity), judges' steps (`guide-step-<n>`), `recent-renders` (five newest, `useRenderRows`); `stand-offline` while `down`.

### NewRender
`/app/new`, `page-new-render`. `scene-picker` with `balance-note`, `card-<id>`, `scene-<id>`, `upload-card`, `upload-blend`, `upload-file`, `upload-start`, `job-error`. A scene or a file runs `createJob`, `addRender`, `navigate(renderHref(job_id))`; `busy` names the action that runs (only that button shows "Starting…" / "Uploading…"). `stand-offline` replaces the controls while `down`.

### Renders
`/app/renders`, `page-renders`. `renders-table` / `renders-list` (rows from `buildRows` in `pages/renders.ts`; statuses by `watchStatuses`, no request without network or while `down`), `renders-empty`, `recorded-runs` (`fetchReplayIndex`, `replayRuns`). Remove drops a forgotten job from the history.

### JobPage
`/app/renders/:id` (Live) and `/app/replay[/:run]` (`?speed=`), `page-job`. Mounts `JobSessionProvider` (new `key` per job or recording) around one column: JobControls, CbBanner, `network-strip` (NetworkStrip), RoguePanel (Live), Timeline with Inspector, PaymentLog, JobOutput. State (`pageState` in `ui/controls.ts`): `queue-info` (position, ETA, `watch-replay`; shown right after the job is created, from `JobInfo`), `session-error`, `job-reset` ("Start a new render") when the job is unknown, `stand-offline`.

### Network
`/app/network`, `page-network`. `network-kind`, the TopologyBar (`topology-bar`: `node-<role>`, `channel-<from>-<to>`, `funding-link`, `hub-peers`); tables turn into cards under 600 px; no session.

### Addon
`/app/addon`, `page-addon`. `addon-link` (`/framemesh_addon.py`, `download`), `addon-steps` (`addonSteps`), `addon-origin`, `addon-copy`.

### NotFound
Any unknown path, `page-not-found`. Links to `/` and `/app`.

`/guide` is the `Guide` under `SiteHeader`; its step links lead to `/app/new` and `/app/renders`.
