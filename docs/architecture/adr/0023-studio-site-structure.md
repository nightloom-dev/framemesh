# ADR-0023: Site structure per the Studio mockup

- Status: accepted (replaces routes and shell of ADR-0021; the rest of ADR-0021 holds)
- Date: 2026-12-18; naezo (web); human decision by naezo 18.12 15:30Z — the "FrameMesh Studio" mockup
  (copy in `.longhaul/tmp/mockup/`, not in git)

## Context

Mockup: one header with tabs instead of the landing page and nine `/app/*` pages; new render, render and recording are
one Studio screen in three columns. The design system is untouched (`styles.css` roles); we take the structure and copy.
Mockup placeholders are replaced with what the product can do; what it cannot do is not drawn. Coordinator and the contract do not change.

## Decision

| Path | Screen |
| --- | --- |
| `/studio` | Studio: new render |
| `/studio/:id` | Studio: render (Live) |
| `/recording[/:run]` (`?speed=`) | Studio on a recording (`/replay/*` is recording files in Caddy) |
| `/renders`, `/network`, `/addon`, `/guide` | Renders, Fleet & Network, Add-on, Guide |

- `location.replace`: `/`, `/app`, `/app/new` → `/studio`; `/app/renders/:id`, `/?job=<id>` →
  `/studio/<id>` (bad id → `/renders`); `/app/replay…`, `/?mode=replay…` → `/recording…`;
  `/app/renders|network|addon` → `/renders|network|addon`. Unknown path: Not found under the header.
- Removed: landing page, Overview, the New render page, `SiteHeader`, the account block, the network strip on the render.
- Header: tabs Studio (goes to the browser tab's last Studio screen), Renders, Fleet & Network,
  Add-on; Channel chip (Artist balance; popover: channel sides, capacity, Hub fee from `fee_ppm`, node
  id, funding tx; no Top up / Close); network badge or "Recording" with exit; Guide with a step counter.
- Studio from 1180 px is three columns (240 / centre / 320), narrower is stacked. Left: new render (scenes,
  `.blend`, read-only settings, "Render over Fiber", recording) or render (summary, Pause / Resume /
  Cancel, New render; on a recording: Play again, speed, exit). Centre: render row, CB banner, large
  frame, grid with a filter by state and worker (client-side), ZIP / MP4 / Anchor. Right: Inspector, Log,
  Workers (frames and earnings per worker; Chaos test: three protocol modes, Live only).
- `JobSessionProvider` mounts Studio with a render or recording; leaving for another tab closes the session, the
  `checkStore` cache stays. `NetworkProvider` is off on `/recording*` (AC-26).
- Render ID is `job_id` (short in the title), no sequential `#N`: there is no server-side list.
- Renders: one table of the browser's renders and recordings: Status, Frames, Paid, Lost (CB failures × price),
  Receipt on L1 (tx or Anchor), Started, ZIP; filters All / Complete / Paused / Breaker trips.
- Fleet & Network: only `/api/network` data: workers, channels, the Artist → Hub → W diagram, Hub peers. No
  Stake, Benchmark, Reputation or "Run a worker": neither that data nor a CLI exists.
- Guide: 5 steps (R-13, ticked by hand), how to read the screens, §11, recording metrics, "Why only Fiber"; USD
  only here (human decision; elsewhere the UI shows only CKB, R-12). Add-on: the real file and stand URL,
  a panel preview from the real add-on.
- `data-testid` of remaining elements are kept; e2e changes URLs and steps.

## Consequences

- No new invariants or dependencies; INV-14 holds. A-13 holds.
- `ACCEPTANCE.md`: AC-23, AC-24, AC-26, AC-29, AC-33 get new URLs and screens.
- `web-site.md`, `web.md`: via milestone M4 tasks. Stand deployment belongs to the neighbour machine (unwinned).
