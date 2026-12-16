# coordinator — local stand (framemesh-920.46)

The join of Studio (`apps/web`) and the real coordinator on a laptop: no coins, no docker, everything on 127.0.0.1.

```
BLENDER_BIN=<path to blender> FFMPEG_BIN=/usr/bin/ffmpeg node apps/coordinator/scripts/dev-stand.ts
```

Prints the coordinator and Studio addresses; SIGINT/SIGTERM (including during startup) or a crash of the stand or any process stops all processes and removes the temp directory; a process that crashed on its own is logged (name, status), exit code 1. Readiness is an exact line from the process, within 60 s; any process exiting during startup fails the startup at once. Startup and CLI tests run with fake children (`test/stand-in.ts`, `entries`, `DEV_STAND_ENTRIES`).
`--no-web` — without Studio. Ports are free and high (the machine's list of busy ports is excluded in `freePort`).

What starts:
- five JSON-RPC servers of Fiber nodes (`serveFnn` from `@framemesh/fnn/fixtures`) on top of one `FakeFnn`: channels
  artist→hub and hub→w1..w3, payment settles at once (`autoSettle`), the hub takes 1 %;
- the real `src/main.ts` with `NETWORK_JSON`, `REPLAY_DIR` and `UPLOAD_DIR` in a temp directory (removed on
  stop); the Studio button "Upload custom .blend" (fields `blend` and `frames`) works against this stand;
- three `apps/worker/src/main.ts` processes with real Blender;
- Studio: `vite` from `apps/web`, proxy `/api` and `/ws` to the coordinator via `COORDINATOR_URL`.

From code: `startStand({ workers, web, env, log })` returns addresses, `fake`, `pids` and `stop()`.
The early-exit error of a child carries an error line from its output (none — the last line); if a port is busy (EADDRINUSE), the coordinator and Studio start again, once, on a new port.
Rogue mode: `POST /api/demo/rogue {worker, mode}` (w2 by default); the Studio buttons hit the same route.

Checks: `apps/coordinator/test/dev-stand.test.ts` (without Blender: nodes, coordinator, `/api/health`, no children after
`stop`; with `BLENDER_BIN`: a 3-frame job to `done`, `output.zip`).

Real nodes: with five `FNN_*_RPC` and `NETWORK_JSON` the stand works with them (Pudge only; without coins a stub) — [coordinator-live.md](coordinator-live.md). `startStand` also returns `network` (`simulated: true` for the stub network), `fake` — only in stub mode.

The rogue route and `ROGUE_ROUTE`: see [coordinator-http.md](coordinator-http.md).
