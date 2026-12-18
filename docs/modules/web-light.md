# Module web-light

- Owner: naezo (see OWNERS)
- Paths: apps/web/src/light/
- Related ADRs: ADR-0024 (design system and Scene Light), ADR-0007

## Purpose

Scene Light: the interface is lit by the render. Verified, paid frames are analysed into coloured rays and light
sources; they drive the surface tint, the relief shadows, the edge lines and the accent colour of Studio. The module also holds the
design tokens and the form grammar every page uses. Nothing here is needed for the product to work: with the
light off every control, status and number is still there.

## Rules

1. The interface works with the light off; no function or status depends on it.
2. Only verified frames give colour. Queued, in-flight and failed frames give none.
3. Text and icons stay neutral. `--error` is for failure only.
4. Shadow direction comes from one place (the engine), never from a component.
5. Motion comes from data: a frame verified, a payment settled, a rejection.

## Files

| File | Role |
| --- | --- |
| `config.ts` | every number: analysis, roles, limits, timings (`CFG`) |
| `color.ts` | OKLab maths, role normalisation, `css()`, additive `addLight()`, `luminance()` |
| `analyze.ts`, `analyze.worker.ts` | 64×36 frame → `FrameLight`; pure, deterministic, runs in a worker |
| `store.ts` | `FrameLight` cache and the source choice: playhead → selected → last verified |
| `surfaces.ts` | registry of `[data-surface]`, `[data-relief-group]`, `[data-relief]`; all layout reads happen here |
| `engine.ts` | target → spring → state → css variables; rays, falloff, edge colour; modes; wave |
| `choreography.ts` | ignition, confirm flash, rejection, finale, their priority, accent hysteresis |
| `drivers/` | idle film (6 fps after 4 s of no input), payment spark, cursor glint and freeze |
| `light.css` | tokens, `@property` registrations, surfaces, raised / inset, grooves, grain |
| `index.ts` | the `light` singleton and the hooks `usePlayhead`, `useLightVersion`, `useFinale` |

## Public API

`light` (`index.ts`) implements `SceneLight`:

- `attachViewport(el)` — the picture box; light positions are frame coordinates mapped into it.
- `ingest(frameId, bitmap)` — analyse a frame; cached until `reset()`.
- `event('verified' | 'rejected' | 'complete', frameId, { quiet? })` — `quiet` marks job history: the frame
  counts, the scenario does not play. The first `verified` after `reset()` ignites the light.
- `setSource(frameId | null)` — the selected frame. `scrub(frameId | null)` — the barcode playhead.
- `spark(path, frameId, ms)` — a dot of the frame's colour along a window-space polyline.
- `reset()`, `setMode(mode)`, `get(frameId)`, `destroy()`, `mount()`.

`FrameLight`: `lights` (1–3, frame coordinates 0..1, weight), `rays` (60 sectors around the frame centre,
clockwise from up: colour and power), `palette` (5), `dominant` (bar colour), `accentHue`, `meanLuma`,
`histogram` (32 bins), `gray`.

## Light model

- **Colour is the dominant hue, not the mean.** A hue histogram weighted by chroma picks the heaviest hue of an
  area; a teal object on salmon ground gives teal or salmon, never their grey average (`dominantColor`).
- **Rays come from the frame perimeter.** Each sector takes the colour of its wedge (the frame edge weighs most) and
  a power relative to the brightest sector. The engine writes them as a conic gradient centred on the frame, so
  every side of the frame throws its own colour and the rays move with the frames.
- **Light is added, not overlaid.** A stop is `panel colour + light × alpha` in gamma sRGB (`addLight`, the
  `plus-lighter` sum), so the hue survives on the dark base. Alpha at the frame edge is 35–45% by exposure.
- **Falloff.** Full light up to the frame edge, then `(1 − t²)²` out to one frame width; beyond that the panel is
  the bare base. The near edge of a panel is visibly lighter than the far one.
- **Edges carry the colour.** `--lc` is a 1 px line in the ray's hue at full chroma; its opacity grows with light.
- **Shadow direction** still comes from the 1–3 sources inside the frame plus a weak fill light from above.

## Markup contract

- `data-surface` — a panel on the floor. Gets the rays and the falloff as background layers. Never nest two.
- `data-surface="stage"` — the matte stage around the viewport (64 px or more). No text on it, so it takes the
  whole light (`--lk: 1`); a panel with text takes 0.6.
- `data-relief-group` — a container whose children share one shadow vector. Columns, the frame grid, the header.
- `data-relief="raised|inset|cast"` — one big element computed on its own (viewport, hero count). At most 30.
- Plain `button`, `a.button`, `.segmented > *` are raised; `input`, `select`, `.inset` are inset. They inherit the
  vector, so a new control needs no attribute.
- `.groove-h`, `.groove-v` — dividers inside a panel. `.inset-over` — a niche whose wall shadow lies over content.
- `.scene-color` — coloured content that goes grey during a rejection.
- Variables written by the engine: `--rays` (conic stops), `--lx`, `--ly`, `--lr0`, `--lr` on surfaces; `--bevel`
  on the picture box (the viewport bevel takes the first light); `--dx`, `--dy`, `--li`, `--lc` (edge colour with
  its alpha), `--sc`, `--dk` on relief; `--accent` and `data-dim` on the root.

## Who feeds it

`src/ui/light-feed.ts` (`useLightFeed`, called once by `Timeline`): resets on a new session, ingests each verified
frame and reports it, reports rejections and the end of the job, sends the payment spark along the route drawn in
`JobControls` (`[data-route]`, `[data-node]`). Live history (payments seen in the first second) is `quiet`; a
recording is always played as live. `src/ui/bitmaps.ts` decodes each frame once for the grid, the viewport and the
analysis.

Instruments read `light.get(k)` and work without the engine: `Barcode` and `Palette` (`src/ui/Barcode.tsx`),
registration marks and the secret-tile frame (`Viewport.tsx`), histograms (`Inspector.tsx`), the worker matrix
(`Workers.tsx`).

## Modes

`data-light` on the root: `full`; `lite` (groups only, no wave, cursor or reflection, static grain, 15 updates/s);
`static` (light changes only with the selected frame); `off` (flat neutral interface, instruments stay). A 2-second
average frame time above 24 ms steps one mode down and never back up. `prefers-reduced-motion`: no film, flashes,
wave or source movement. For testing: `localStorage['framemesh.light'] = 'off'` (pins the mode).

## Limits kept by construction

- Main text on a lit panel keeps 7:1 contrast for any hue, flash included: a text panel takes 0.6 of the light
  (`CFG.surface.textShare`; test in `engine.test.ts`). The stage is not clamped and carries no text.
- At most 30 DOM writes a second; no layout reads in the tick; the animation loop stops when the state settles.
- Confirms within 400 ms merge into one flash; at most two flashes a second.
- Accent never lands within 30° of the error hue; a grey frame keeps the interface monochrome.

## Notes for the worker

- Do not add colours to area css: tokens only. Status is shape, not hue.
- A component must not compute its own shadow or read the light state; add an attribute and let the engine write.
- No `fetch` in this module (`requests.arch.test.ts`).
- Tests are pure and DOM-free: `color`, `analyze`, `engine` (maths), `store`, `choreography` (fake timers).
- Not built: light sources on pages without a viewport (Renders, Fleet & Network), the share image, a user toggle.
