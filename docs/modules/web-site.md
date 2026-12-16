# Module web-site

- Owner: naezo (see OWNERS)
- Paths: apps/web/
- Contracts: docs/architecture/contracts/protocol.md
- Related ADRs: ADR-0021 (site structure), ADR-0007, ADR-0019

## Purpose

The site around the job page: routes, navigation, the `/app/*` shell, the network provider, the render history and one file per page. Area components and the session are in web.md.

## Public API

- `src/routes.ts` (pure): `Route`, `matchRoute(pathname)` (unknown path -> `not-found`; `:id` and `:run` are one decoded segment, an id not matching `JOB_ID_RE` is kept: the job page shows `badIdMessage`), `renderHref(id)`, `replayHref(run?, speed?)`, `legacyRedirect(search)` (`?mode=replay[&run=][&speed=]` -> `/app/replay[/<run>][?speed=]`, good `?job=` -> `/app/renders/<id>`, bad `?job=` -> `/app/renders`, else `null`).
- `src/nav.tsx`: `navigate(href)` (pushState, notify, scroll to top), `useRoute()` -> `{ route, search }`, `interceptLinks()` (one click handler on `document`: left button, no modifiers, same-origin `<a>` without `target` or `download`, path known to `matchRoute`). Links stay plain `<a href>`. `App.tsx` only picks the page, replaces legacy links (`location.replace`) and mounts providers.
- `src/network.tsx`: `NetworkProvider({ enabled })`, `useNetwork()` -> `{ network, down }`: `GET /api/network` with the retry of `networkRetryMs` through `api.ts`. Enabled on `/app/*` except `/app/replay*`; `/`, `/guide` and Replay send no request (AC-26).
- `src/renders-history.ts` (pure): `loadRenders(storage)`, `addRender(storage, { job_id, scene, created_at })`; key `framemesh.renders`, newest first, no repeated id, at most 50, broken JSON -> empty list. `scene` is a demo scene id or `upload`. The stand keeps no list; the Renders page says so.
- `src/format.ts`: `formatCkbShort(shannons)` — at most 4 decimals, truncated; the full value goes into `title`.

## Shell

`src/shell/AppShell.tsx` + `shell.css`, on `/app/*` (`data-testid`): `app-nav` with `nav-overview`, `nav-new`, `nav-renders`, `nav-network`, `nav-addon`, `nav-guide` (`aria-current="page"` on the current one; Renders covers a job and Replay); on top the brand, `mode-badge` with `network-badge` (`Replay` on `/app/replay*`), `artist-balance` (artist->hub channel, `—` without network, hidden in Replay) and `account` ("Demo artist · simulated" and the Artist node id). Under 900 px the menu is a row above the content. `SiteHeader` (`site-header`) is the header of `/`, `/guide` and Not found: brand, Guide, Launch app.

## Pages

Each page is `src/pages/<Name>.tsx` + `<name>.css`; the root is `<main data-testid="page-<name>">` with an `<h1>`. Shared by the stubs: `StandOffline` (`stand-offline`: "Live stand is offline" and a link to the recording).

### Landing
`/`, `page-landing`. Links: `launch-app` (`/app`), `watch-replay` (`/app/replay`), Judges' 2-Minute Test (`/guide`).

### Overview
`/app`, `page-overview`. A `New render` link; `stand-offline` while `down`.

### NewRender
`/app/new`, `page-new-render`. `scene-picker` with `scene-<id>` and `upload-blend`, `job-error`. A scene or a file runs `createJob`, `addRender`, `navigate(renderHref(job_id))`. `stand-offline` replaces the controls while `down`.

### Renders
`/app/renders`, `page-renders`. `renders-list` from `loadRenders`, links to `/app/renders/<id>`, a link to the recording.

### JobPage
`/app/renders/:id` (Live) and `/app/replay[/:run]` (`?speed=`), `page-job`. Mounts `JobSessionProvider` (new `key` per job or recording) around the `.studio` grid: TopologyBar, JobControls, job state, Timeline, Inspector, PaymentLog, RoguePanel, JobOutput; CbBanner above. Job state, in the `scene` grid cell: `queue-info` (position, ETA, `watch-replay`), `session-error`, `job-reset` ("Start a new render", `/app/new`) when the job is unknown.

### Network
`/app/network`, `page-network`. TopologyBar from `useNetwork()`; no session.

### Addon
`/app/addon`, `page-addon`. `addon-link` (`/framemesh_addon.py`, `download`).

### NotFound
Any unknown path, `page-not-found`. Links to `/` and `/app`.

`/guide` is the `Guide` under `SiteHeader`; its step links lead to `/app/new`.
