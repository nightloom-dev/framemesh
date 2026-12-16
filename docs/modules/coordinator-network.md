# coordinator — network, health, balances (framemesh-920.24, part A)

Live reading of the five Fiber nodes. Files: `apps/coordinator/src/network.ts` (reader `createNetworkReader`), `balances.ts` (`balances` events), wiring — `server.ts` (option `fiber`) and `main.ts`. The reader takes five `Fnn` clients, the network file and a clock, so tests run on `FakeFnn` and fake timers. Without the `fiber` option both routes answer 404.

## Routes (public, GET, no query parameters)

`GET /api/network` → `NetworkInfo`. From the `NETWORK_JSON` file: node roles and ids, channel id, direction, funding tx, `fee_ppm`, Explorer link template. Live: `local_balance`, `remote_balance`, `capacity` (sum of the node's four balances, as the channel script writes it) and `ready` — from `list_channels` of the opening node (artist and hub); `hub_peers` — from the hub's `list_peers`. Copies of these fields in the file are a snapshot from setup time and are never returned. A channel the node does not show: `ready: false`, three numbers 0. A needed node did not answer — 503 `{"error":"node unreachable"}`, no stale numbers. `fee_ppm` is live too (from the same `list_channels`, the fee is changed by `update_channel`); the file value is only for a channel the node does not show.

`GET /api/health` → `HealthResponse`, 200 when all are `ok`, otherwise 503 with the same body. Failure of the read itself — 503 `{"error":"health unavailable"}`.

## Health checks (fixed names)

- `node_artist`, `node_hub`, `node_w1`, `node_w2`, `node_w3` — `node_info` answers.
- `channel_artist_hub`, `channel_hub_w1`, `channel_hub_w2`, `channel_hub_w3` — the channel from the file exists at the opening node and is `ChannelReady` (`isChannelReady`).
- `balance_artist_hub` — Artist's free `local_balance` is not below `ARTIST_MIN_BALANCE_SHANNONS`; `balance_hub_w1..w3` — Hub's `local_balance` in the channel to the worker is not below `HUB_WORKER_MIN_BALANCE_SHANNONS`. A balance that cannot be assessed (node did not answer, channel missing or not ready) is `ok: false`, `detail` = `unknown`. A node going down fails its `node_*`, its `channel_*` and dependent `balance_*`, nothing else.
- `worker_w1..w3` — the worker's socket is connected to the coordinator.
- `blender` — the `BLENDER_BIN` file exists, is a regular file and executable; no process is started.

`detail` is a short fixed text by failure kind ("node did not answer", "channel not found on the node", "channel is not ready", "balance below the minimum", "worker is not connected", "blender binary is missing or not executable"). The node's error text, address, id and path reach neither the body nor the log. Log on failure: `health failing: <check names>`; on network 503 — `network read failed`; the line is written once per computation, not per request served from cache.

## Cache and timeouts

Node calls run in parallel. The health and network clients are created in `main.ts` separately from the payment agent's client, with `timeout_ms` = 3000 (`NODE_TIMEOUT_MS`), so a hung node does not hold the answer longer than 3 s. One computation at a time, shared by parallel requests; the network answer is cached for 2 s (`CACHE_MS`), health for 5 s (`HEALTH_CACHE_MS`), by the `clock` time. A failure is cached for the same time: while a node is down, requests to `/api/network` do not turn into node calls (the hub is on the payment path). The `worker_*` check is part of the health cache.

## Environment

New required: `FNN_HUB_RPC`, `FNN_W1_RPC`, `FNN_W2_RPC`, `FNN_W3_RPC` (next to `FNN_ARTIST_RPC`, same rules: http(s) URL, the error names the variable). `NETWORK_JSON` is now checked in full by `assertNetworkInfo` (the file as written by `npm run setup-channels`: lowercase ids, four channels). Optional: `ARTIST_MIN_BALANCE_SHANNONS` (default frame price × 24, a whole job by default), `HUB_WORKER_MIN_BALANCE_SHANNONS` (default frame price), `BLENDER_BIN` (default `/opt/blender/blender`). An integer from 1.

## `balances` events

Type `BalancesEvent`: `artist` — Artist's local balance in the channel to Hub, `hub` — Hub's local balance, the sum over all its ready channels, `workers` — the worker's local balance in channel Hub→Wi. The source is **one** `list_channels` of the hub: the counterparty's side is the hub's `remote_balance`, five calls are not needed, and the picture over the four channels is consistent. A channel from the file missing or not ready — the read counts as failed.

Published to the job stream through the core's `publish`: once at the first `running`, after each `frame_paid`, once at the final state (`done`, `failed`, `cancelled`). At most one read per job. A `frame_paid` during a read sets exactly one repeat (a flag, no queue); a final state during a read gives one more, the last read. After the last event nothing is published; on server stop (`close`) all jobs are silent and no new reads happen (a waiting repeat is dropped). A read failure — line `balances read failed` in the log, event skipped, job, payments and verdicts untouched. `resume` after a pause gives no new start.

## Periodic rebalance (`rebalance-timer.ts`)

`REBALANCE_INTERVAL_MS` — every this many ms the coordinator calls `rebalance()` from `@framemesh/fnn` (SPEC §10.2: workers pay Artist back W→Hub→Artist). Empty or 0 — off, the default; the operator turns it on at the stand. Nodes — the same clients as health and network; threshold — `artistMinBalance` (same value as health, `ARTIST_MIN_BALANCE_SHANNONS`), fee — `HUB_FEE_PPM` (default 50000).

Rules (lead's decision):
- A pass does not start if there is a job not in a final status (core `hasActiveJob()`: queued, running, paused) or a worker still holds a frame (for a cancelled or failed job, a frame in payment or verification). One check, at the start of the pass.
- A job created during a pass runs as usual: it is neither blocked nor delayed. The return payments do not hinder frame payment, they only add liquidity to Artist.
- Two passes do not run at once: a tick arriving during a pass is skipped.
- A pass error does not crash the coordinator or cancel the next tick; the log gets `rebalance pass failed` without the error text.
- `stop()` of the coordinator stops the timer and waits for the current pass.
- No separate event, no new contract fields. So after a pass the Studio panel shows the old Artist balance until the first `balances` event of the next job (read at its first `running`); `GET /api/network` returns the new balance when its cache expires (`CACHE_MS`, 2 s).

Log: one line per pass, `rebalance: artist <before> -> <after>; w1 paid <amount>, w2 skipped 0 (<reason>), ...` or `rebalance: not needed, artist <balance>`. Reasons are only the fixed texts of the `rebalance` report; keys, channel ids, hashes, invoices and addresses are not written.
