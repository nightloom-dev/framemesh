# ADR-0007: Web stack: React + Vite without extra libraries

- Status: accepted
- Date: 2026-12-13
- Machine/author: naezo (web module)
- Task: M1, PHASE0 N4

## Context

SPEC §3.1: React + Vite + TS, WebCrypto, Canvas. Two pages (`/`, `/guide`); state is the job event stream
(SPEC §6.2) and Replay (§9.4); the rule "simple code without needless dependencies" (§1.2).

## Options

1. React + Vite + router + state manager + UI kit.
2. React + Vite, the rest from the platform: `location.pathname`, `useReducer`, CSS variables, `<video>`, Canvas.

## Decision

Option 2.
- `apps/web` dependencies: `react`, `react-dom`; dev: `vite`, `@types/react`, `@types/react-dom`.
  `@vitejs/plugin-react` is not needed: Vite 8 compiles TSX itself (`jsx: react-jsx` in tsconfig); Fast Refresh
  is not critical.
- Routes by `location.pathname` (`/`, `/guide`); job state is a pure reducer over `JobEvent`
  (tested by vitest without DOM); styles: dark theme variables in `styles.css`, an area's CSS in a file next to its
  component; system monospace font.
- The event source is one interface: live (`/ws/jobs/:id` + `/api`) and Replay (`/replay/<run>/…` as static files,
  `ReplayManifest` format). Frame check: `verifyFrame` from `@framemesh/protocol` in the browser.
- Dev: `vite` proxies `/api` and `/ws` to `COORDINATOR_URL` (default `http://localhost:8080`).
- AC-3: e2e builds `@framemesh/protocol` with `vite build` (lib, in memory) and loads it into the page;
  test code does not ship in the product.

## Consequences

- `deps.allow`: react, react-dom, vite, @types/react, @types/react-dom → ADR-0007.
- `apps/web/tsconfig.json` overrides `module/moduleResolution: Bundler`, `jsx: react-jsx`.
- New UI libraries only via a new ADR.
