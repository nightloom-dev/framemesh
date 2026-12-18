# ADR-0024: Design system and scene light (Scene Light)

- Status: accepted (replaces the ADR-0023 line "the design system is untouched"; ADR-0023 routes and structure hold)
- Date: 2026-12-18; naezo (web); human decision by naezo — the "FrameMesh · Scene Light" spec, version 2

## Context

The UI was a neutral dark theme on Radix scales: the render, the reason the product exists, did not affect
the screen. The spec sets a different idea: the UI is a room lit by the frame. Only verified and paid frames
bring colour into the UI; form (raised, inset, flat) reads even without light.

## Decision

- **Tokens** (`apps/web/src/light/light.css`): floor, two surfaces, recess, two text tones, `--error`,
  `--accent` (white until the first verified frame), 3 px seam, 3 px radius, durations. Radix scales and
  the `--bg/--panel/--ok/--danger/…` roles are removed. Area css uses tokens only.
- **Form grammar**: `[data-surface]` panels lie on the floor, separated by a seam, no borders; inside a panel,
  grooves. Raised is pressed (buttons, tabs), inset holds content (frames, fields), flat
  informs. Status is encoded by icon shape; colour only for a rejection (`--error`).
- **Font** Hanken Grotesk: the woff2 file is in the repo (`src/light/fonts/`, OFL licence alongside), no package
  and no external requests. The thin weight is only for the main counter.
- **Light**: the `apps/web/src/light/` module (described in `docs/modules/web-light.md`): frame analysis in a Web
  Worker → `FrameLight` → store (source: playhead, selected frame, last verified) → engine
  (spring without overshoot, at most 30 DOM writes per second, loop sleeps at rest) → css variables of
  surfaces and relief. Choreography (ignition, reveal, confirmation, rejection, finale, idle film)
  is driven by job events. All numbers are in `light/config.ts`.
- **Light model** (18.12 revision per the human naezo's remarks): an area's colour is the dominant tone, not the
  mean; rays are 60 sectors around the frame centre, a conic gradient from the frame centre fading from its
  edge; light is added to the base additively, 35–45% at the frame edge. A panel with text takes 0.6 of the light
  (body text keeps 7:1), the textless scene around the viewport takes all of it. The spec's L 0.26 cap is removed:
  with it the light looked washed out. The viewport is about half the window height, inset, with a bevel.
- **Five rules**: the UI works with light off; only verified frames give colour; text and
  icons are neutral; shadow direction comes from one source; motion comes from data.
- **Modes** `data-light="full|lite|static|off"` on the root: auto-downgrade when the mean frame exceeds 24 ms,
  never upgrades back; `prefers-reduced-motion` removes motion. No user switch;
  for testing, `localStorage['framemesh.light']`.
- **Instruments** instead of decoration: job barcode (instead of a progress bar), frame palette, registration marks
  and the secret tile frame, histograms in Checks, worker matrix, payment spark along the route.
- **Scope**: tokens and form on all pages; light only on Studio (it has the viewport). Renders,
  Fleet & Network, Add-on and Guide stay on fill light.

## Consequences

- No new npm dependencies; `deps.allow` unchanged. The bundle gains the font (34 KB) and the analysis worker.
- `data-testid` and the markup e2e relies on are kept; `SceneLight.event` gains a `quiet`
  flag: an event from job history does not play the scenario (a job with ready frames loads without a wave).
- Light makes no requests (no `fetch` in `light/`) and does not change the session, frame checking or protocol.
- Not done: light sources on pages without a viewport (spec section 9.9), a social image
  from the barcode, a user mode switch.
