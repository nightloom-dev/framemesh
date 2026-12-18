# Module web-site

- Owner: naezo (see OWNERS)
- Paths: apps/web/
- Contracts: docs/architecture/contracts/protocol.md
- Related ADRs: ADR-0023 (Studio structure), ADR-0021, ADR-0007, ADR-0019

## Purpose

The site around the job page: routes, navigation, the shell (header), the network provider, the render history and one file per page. Area components and the session are in web.md.

## Public API

- `src/routes.ts` (pure): `Route` (`studio`, `job`, `replay`, `guide`, `renders`, `network`, `addon`, `not-found`), `matchRoute(pathname)` (`/studio`, `/studio/:id`, `/recording[/:run]`, `/renders`, `/network`, `/addon`, `/guide`; `:id` and `:run` are one decoded segment, a bad id is kept: the page shows `badIdMessage`), `isStudio(route)`, `renderHref(id)` -> `/studio/<id>`, `replayHref(run?, speed?)` -> `/recording…`, `legacyRedirect(pathname, search)` for paths `matchRoute` does not know (`/`, `/app`, `/app/new` -> `/studio`; `/app/renders|network|addon` -> `/renders|network|addon`; `/app/renders/<id>`, `/?job=<id>` -> `/studio/<id>`, bad id -> `/renders`; `/app/replay…`, `/?mode=replay…` -> `/recording…` with `speed`; else `null`). `App.tsx` replaces them with `location.replace`.
- `src/nav.tsx`: `navigate(href)` (pushState, notify, scroll to top), `useRoute()` -> `{ route, search }`, `interceptLinks()` (one click handler on `document`: left button, no modifiers, same-origin `<a>` that opens in the same window and does not download, address known to `matchRoute`), `internalHref(ev, a, origin, here)` (the address to follow, or `null`: a link that differs from the current address only by `#anchor` is left to the browser, which scrolls itself) and `isCurrent(href, here)` (a click on the current address adds no history step, it only scrolls to top). Links stay plain `<a href>`. `App.tsx` only picks the page, replaces legacy links (`location.replace`) and mounts providers.
- `src/network.tsx`: `NetworkProvider({ enabled })`, `useNetwork()` -> `{ network, down }`; `pollNetwork(get, set)` requests `GET /api/network` through `api.ts` with the retry of `networkRetryMs`; the returned stop function aborts the request in flight (ADR-0019). Enabled everywhere except `/recording*`: a recording sends no request (AC-26). The only reader of `/api/network` in the product.
- `src/renders-history.ts` (pure): `loadRenders(storage)`, `addRender(storage, { job_id, scene, created_at })`, `removeRender`, `setTrips(storage, job_id, n)` (CB trips of a Live job, only upward, written by Studio; no field = 0); key `framemesh.renders`, newest first, no repeated id, at most 50, broken JSON -> empty list. `scene` is a demo scene id or `upload`. The stand keeps no list; the Renders page says so.
- `src/format.ts`: `formatCkbShort`, `formatUtcMinute(iso)` ("2026-12-16 10:42Z"), `formatSize(bytes)`.
- `src/ui/channel.ts`: `artistChannel(network)` -> `{ channel, balance }`; `channelPopover(network)` -> sides, capacity, Artist node id, funding tx (the Channel chip); `networkBadge` (`Recording` on a recording). `src/ui/topology.ts`: `ROLES`, the one list of node roles.
- `src/page-title.ts` (pure): `pageTitle(route)` -> "Renders · FrameMesh"; a job and a recording use `jobTitle`; `App.tsx` sets `document.title`.
- `src/guide/metrics.ts`: `useDefaultMetrics()` (the default recording's metrics, one request per mount), `Metrics`, `metricsNote(m)` (loading, none, error text); used by Guide.

## Shell

`src/shell/AppShell.tsx` + `ChannelChip.tsx` + `shell.css` wrap every page, Not found included (`site-header`): brand; `app-nav` with `nav-studio` (the last Studio address of this browser tab, `sessionStorage`), `nav-renders`, `nav-network`, `nav-addon` (`aria-current="page"`); on the right the chip `channel-chip` (Artist balance, `artist-balance`; click opens `channel-popover`: Your side / Hub side with a bar, Capacity, Hub fee, Node + copy, funding tx, link to `/network`; no Top up or Close; closes on outside click and Esc), `mode-badge` with `network-badge` (`Recording` and `exit-recording` on `/recording*`; no chip there), `nav-guide` with "N / 5" steps. Under 600 px the header wraps and the tabs scroll sideways. From 1180 px a Studio page is as tall as the window.

## Theme

`src/styles.css`: dark Radix Colors scales (values copied, no package — ADR-0007) and the roles built on them (`--bg`, `--panel`, `--fill`, `--border`, `--border-control`, `--text`, `--muted`, `--accent`, `--ok`, `--danger`, …). Area and page css use roles only: no hex, no scale steps. Colour goes to the status dot and to a deviation (a failed frame, a cut-off worker); text of a normal state stays plain; blue is for focus and selection. `.num` is tabular figures in the body font; monospace (`--mono`) is for hashes and addresses. One main action per screen: `button.primary` / `a.button.primary`.

Shared pieces (classes in `styles.css`, components in `src/ui/`): `Status` + `statusTone` (`.status[data-tone]`: a dot and the word as it came, css capitalises it), `.stats` (a strip of numbers), `Notice` (title, one line, actions; `tone="warn"` for the offline stand), `.table` with `.r` for numeric columns, `.row-list`, `.segmented`, `.section-head`, `.copy-field` + `CopyButton`, `icons.tsx` (inline SVG, no library), `NewRenderLink` (to `/studio`; disabled while the stand is down).

## Pages

Each page is `src/pages/<Name>.tsx` + `<name>.css`; the root is `<main data-testid="page-<name>">` with an `<h1>`. `StandOffline` (`stand-offline`: a warn `Notice` "Live stand is offline" with one link, to the recording) is shared. `index.html` carries the description and `public/favicon.svg`.

### Studio
`/studio`, `/studio/:id`, `/recording[/:run]` (`?speed=`), `page-studio` (`data-mode`: `new`, `live`, `replay`); `pages/Studio.tsx`. From 1180 px three columns (240 / centre / 320, each scrolls), narrower stacked. `/studio/:id` and `/recording` mount `JobSessionProvider` (new `key` per job or recording); `/studio` has no session.
- New render (left): `scene-picker` with `scene-<id>` (aria-pressed; preview `scenePreview`), `upload-card` / `upload-blend` / `upload-file`, read-only `settings` (frames, resolution and samples of a demo scene, price, maximum), `render-start` ("Render over Fiber": `createJob`, `addRender`, `navigate(renderHref)`), `balance-note`, `job-error`, `watch-replay`. `stand-offline` replaces all of it while `down`.
- Open render (left): `job-controls` ("This render", Pause / Resume / Cancel as `job-<action>`, `artist-remaining`, `new-render`; a recording: `replay-again`, `replay-speed-<n>`, Back to testnet). Centre: `JobTitle` (`job-status`, `job-verified`, price, spent, lost, timing), CbBanner, Timeline, JobOutput. Right: tabs `tab-inspector` / `tab-log` / `tab-workers` (Inspector, PaymentLog, RoguePanel in Live); a frame click returns to Inspector. States by `pageState`: `queue-info`, `session-error`, `job-reset`, `stand-offline`.

### Renders
`/renders`, `page-renders`. One table `renders-table` / `renders-list`: browser renders and recordings (`buildRows`; recording = `recorded-run` row, numbers `—`). Columns: Render, Status, Frames, Paid, Lost (max(history `trips`, non-PASS) × price: `verdicts` keeps the last verdict per frame), Receipt on L1 (`postAnchor`/`pollAnchor` until committed; cancelled/failed `—`), Started, ZIP. Client filters All / Complete / Paused / Breaker trips; no status requests while `down`. `renders-empty`; Remove drops a forgotten job.

### Network
`/network`, `page-network`: `network-kind` (price + Hub fee on top, network), `workers-table` (`workerRows`), TopologyBar (`topology-bar`, `node-<role>`, `channel-<from>-<to>`, `funding-link`, `hub-peers`); one column under 600 px; no session.

### Addon
`/addon`, `page-addon`. `AddonInstall` (`src/guide/`, shared with `/guide`): `addon-steps` around `addon-link` (`/framemesh_addon.py`, `download`), the steps (`addonSteps`), `addon-origin` and `addon-copy`.

### NotFound
Any unknown path, `page-not-found`. One link, to `/studio`.

`/guide` is the `Guide` in the same shell.
