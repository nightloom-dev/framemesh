# ADR-0021: Site structure — landing page at `/`, app under `/app`

- Status: accepted; routes and shell replaced by ADR-0023
- Date: 2026-12-16
- Machine/author: naezo (web module); human decision by naezo 16.12 15:30Z
- Tasks: framemesh-ykp (submission 18.12)

## Context

Studio is one page: the eight areas of SPEC §9.1 as identical panels. No main action, a job is not an
object with its own URL, the offline stand draws eight disabled panels, Live and Replay are menu items.
The human decided: the site needs a product structure (landing page and app), entry without login. The backend has no
users and no job list; coordinator is not changed before the freeze.

## Options

1. Keep one page, rearrange the panels.
2. Landing page and a multi-page app, routing in our own code (ADR-0007: no libraries).
3. The same with a router library and real login: a new dependency and an edit to the neighbour machine's module.

## Decision

Option 2.

Routes (`src/routes.ts`, pure `matchRoute(pathname)`; an unknown path shows a Not found page):

| Path | Page |
| --- | --- |
| `/` | landing page: what it is, "Launch app" button, recording, `/guide` |
| `/guide` | as now; steps lead to app pages |
| `/app` | Overview: stand state, Artist channel balance, judge checklist, recent renders |
| `/app/new` | New render: scene or `.blend`, price and estimate before start |
| `/app/renders` | this browser's renders and Replay recordings |
| `/app/renders/:id` | job (Live) |
| `/app/replay`, `/app/replay/:run` | the same job page on a recording; `?speed=` as before |
| `/app/network` | full Topology |
| `/app/addon` | add-on: file and install steps |

- Old links: `/?mode=replay[&run=][&speed=]` and `/?job=<id>` → the new URL via `location.replace`.
- In-site navigation uses `history.pushState` (`src/nav.tsx`: `navigate`, `useRoute`, one interceptor for
  clicks on own links): the shell and the frame-check cache (`checkStore`) survive page changes.
- `/app/*` shell (`src/shell/`): section menu, mode and network badges (former `mode-badge`,
  `network-badge`), Artist balance, the "Demo artist · simulated" account with the Artist node id. No login:
  the artist side is simulated (SPEC §11), a login field would be fake.
- Network: `NetworkProvider` (`src/network.tsx`) at app level: `GET /api/network` with the existing retry.
  It is off on `/app/replay*`: Replay still sends no requests to `/api` or `/ws` (AC-26).
- Only the job page mounts `JobSessionProvider`, which gets `mode`, `jobId` or `run`, `speed` as
  parameters, not from `location.search`. `startLive` and `resetJob` go away: `/app/new` creates the job and
  navigates to `/app/renders/:id`.
- Render list: `src/renders-history.ts`, ids of jobs created in this browser (`localStorage`) plus
  recordings from `/replay/index.json`. The page says so: no server-side list.
- Job page: header (status, progress, only available actions), CB banner, network strip (5 nodes,
  balances, cut-off worker), frames, payments, result; Inspector is a closable side panel for the selected frame;
  attacks are a "Demo controls" block, Live only; in Replay, "Play again" and speed replace job controls.
  Offline, queued and "job not found" are page states, not disabled panels.
- `data-testid` of the former areas and their fields are kept: e2e changes URLs and steps, not assertions.
- Each page is `src/pages/<Name>.tsx` with its own css; shared styles: `styles.css`.

## Consequences

- Invariants: none new. INV-14 holds: no new `fetch` call sites; pages go through `api.ts` and `source/`.
- Dependencies: none new.
- SPEC §9.1 describes a single screen; assumption A-13: the §9.1 elements remain, but on different pages.
- `ACCEPTANCE.md`: AC-23, AC-24, AC-26, AC-29 get new URLs and area sets; new AC-33 (structure).
- Note `docs/modules/web-site.md` (English, ADR-0017): routes, shell, pages; `web.md`:
  session, sources, checking.
- README and MILESTONES: Replay URL is `/app/replay`; the old one still works.
