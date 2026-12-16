# coordinator: L1, implementation (framemesh-hez.10)

Code follows the probe ([coordinator-l1.md](coordinator-l1.md), [coordinator-l1-stake.md](coordinator-l1-stake.md)); SPEC 7.1-7.3, AC-13, AC-14.
Phase A: code and unit tests on a fake, no live transactions.

## Layout (`apps/coordinator/src/l1/`)

| File | What |
| --- | --- |
| `client.ts` | `L1Client` port (only the needed calls), `guardNetwork`, `watchTx`, constants: Pudge genesis (from `@framemesh/fnn`), `FEE_RATE = 1000n` |
| `ccc-client.ts` | only import of `@ckb-ccc/ccc` (1.3.9, ADR-0004); `main.ts` loads it with `import()` only when L1 is on |
| `reputation.ts` | cell data, `buildAnchorJob` (counters and receipt from the job history), `merkleRoot` from `@framemesh/protocol` |
| `anchor-queue.ts` | anchor queue and state file |
| `stake.ts`, `register-cli.ts` | Stake Cell, launch lock; `apps/coordinator/scripts/register-workers.ts` only calls `main`; `npm run register-workers` waits for the shim `scripts/register-workers.ts` (folder closed to the worker, as `setup-channels`): `import '../apps/coordinator/scripts/register-workers.ts';` |
| `fake-l1.ts` | chain fake for tests (prod does not import it, INV-9) |

HTTP: `POST /api/jobs/:id/anchor` (`server.ts`), `GET /api/jobs/:id` returns `anchor` after the first anchor. Codes: 404 no job, 409 the job is not yet
`done|failed|cancelled` or a frame is still being paid/verified (`engine.settling`, lead's call: cancelled and failed are anchored
when nothing is in flight, else the receipt stays incomplete forever), 429 limit (bucket `anchor:<client>`, `Retry-After: 60`, as with `rogue`),
503 `L1 is not configured` or stopping, 502 the chain did not accept the anchor (retry possible), 200 `{tx_hash}`.

## Setup (`config.ts`, `loadL1Config`)

L1 is enabled by the key `COORDINATOR_CKB_KEY_FILE` (an absolute path, not a value; file = 64 hex, read on first write).
Without it the coordinator starts as before. Also: `L1_STATE_DIR` (required with the key, writable), `CKB_RPC_URL` (default
`https://testnet.ckb.dev/`; https, http only for localhost; HTTP transport: ccc's WebSocket keeps the process alive), `STAKE_CKB` (200, not less than 143), `L1_POLL_LIMIT_MS` (300000),
`L1_POLL_INTERVAL_MS` (1000). In compose the key is `COORDINATOR_CKB_KEY_FILE_HOST` (host path, mounted `ro`
at `/run/secrets/ckb-coordinator.key`; empty = `/dev/null`, L1 off), state in the `l1` volume. The host file must be readable by uid 10001.

## Rules (what is implemented, from the probe review)

- Network: the Pudge genesis is checked before any write, key read or build; a foreign chain = error before the key is read. `createCccL1` returns
  only a client under `guardNetwork`; no bypass.
- Fee rate 1000 everywhere. The hash is taken from the signed transaction (`signTransaction`, then `hash()`: cell deps are added during preparation,
  so we compute the hash after it), saved to disk before `send`; the `send` response hash is compared, a mismatch goes to the log and the list.
- The next anchor is built after the last one is `committed` (`settleLast`); poll `getTransactionNoCache` with a limit;
  `undefined` past the limit = dropped: `cache.clear()`, re-read the cell, rebuild (up to 3 attempts).
- Idempotency: each attempt starts with the job's own recorded `hashes`; any `committed` = the job is already in the cell
  (committed late, while down, or after a queue failure): record this hash, send nothing. Only then read the cell; a receipt with this `job_id` and no committed hash (state lost) = error, not an increment.
  Counters = the cell now, plus the job once. Send error: the node may have accepted the transaction, so `watchTx` decides "dropped"
  over the whole limit, not one poll; an unreachable node while polling is not a "no".
- The Type ID and creation hash go to disk before `send`; with no saved id we look for the Type ID cell under the coordinator lock
  (`findCells`, `filter.script` = Type ID code hash, prefix match): one = take, several = error, none = create.
- Stake: found by worker lock, no type, with data; needs `fnn_node_id` and capacity ≥ `STAKE_CKB`; each cell waits for `committed` before
  the next; the send hash is on disk and awaited at start; a parallel launch is blocked by `<state>.lock`.

## Decisions the SPEC does not give

- File `anchor-state.json` in `L1_STATE_DIR`: `{v, type_id, creating, last, jobs: {job_id: {status, hash, hashes}}}`, written via
  `.tmp` and `rename`. Records are kept (a forgotten job would be counted again), ~150 bytes per job. One coordinator per directory:
  `anchor-state.json.lock` with a pid (`lockState`: a dead, empty, broken or own past lock is removed; a second container on the same volume does not see it; `register-workers` has one too). File `stake-state.json`: `{v, pending: {w: hash}}`.
- Data Reputation Cell: `{v:1, kind, workers:{w1,w2,w3:{verified,failed,cb_trips}}, receipt}`. Fixed shape: ~350 bytes,
  ~540 with each counter at 2^53. Limit `MAX_REPUTATION_BYTES = 1024` (cell 126 + 1024 = 1150 CKB), above it `encode` throws. Capacity
  grows with data and is paid by the coordinator key: the account needs hundreds of CKB in reserve. Shorter data does not return capacity.
- `HASH_MISMATCH` (our error) goes in neither `verified` nor `failed`. `failed` = frames with a non-PASS verdict (by `frame_verified` events),
  a worker's counter is taken by the worker of the frame's last `frame_encrypted` (the paid attempt), not by `frame_assigned`. `merkle_root` — over paid frames in `frame_paid` order, the hash
  of the paid attempt (the frame's last `frame_encrypted`).
- `POST anchor` answers after sending, but before sending it waits for the previous anchor and, if a transaction was dropped, for a rebuild. The poll limit L
  (`L1_POLL_LIMIT_MS`) is per wait: on a fake clock the answer came after 2.3 L, the queue freed after 3.5 L;
  worst finite case: 5-6 L to the answer, 7-8 L of queue hold; a `pending` transaction has no limit.
  If the first transaction was dropped and a second went out, the `tx_hash` from the first response is dead: the current one is in `GET /api/jobs/:id` and in a repeated `POST`.
- `proposed` is shown in the API as `pending` (AnchorInfo knows two statuses).

## Open

- A `pending` transaction: the queue waits, no limit.
- `POST` waits (no 202 with polling). An unfinished payment gives 409 ("still settling").
- A state file restored from an old copy is not supported: a job with a receipt in the cell and no own `committed` hash gives error 502, fix by hand.
- Two Reputation Cells after a late creation commit: error "several Type ID cells", fix by hand.
- That the node returns `rejected` without a body is inferred; only `unknown` was checked live. `ErrorClient*` by `instanceof` are not used.
- `/dev/null` as key file with a read-only root: checked only via `docker compose config`.
- Live run: below.

## Live run on the stand (commands; run by the lead)

Needed: the coordinator key file (0600, outside the repo, account with reserve: 3 x 200 CKB stakes, cell ~500, fees), `workers.json`:
`{"w1":{"address":"ckt1...","hw_profile":"..."},"w2":{...},"w3":{...}}` with the workers' public addresses, stand `network.json`.

```
export COORDINATOR_CKB_KEY_FILE=<path> L1_STATE_DIR=<dir> WORKERS_FILE=<workers.json> NETWORK_JSON=<network.json>
node apps/coordinator/scripts/register-workers.ts   # w1..w3: created; again: exists x3, no transactions
# coordinator with the same COORDINATOR_CKB_KEY_FILE and L1_STATE_DIR; finish a job (done), then
curl -s -X POST http://127.0.0.1:8080/api/jobs/<job_id>/anchor      # {"tx_hash": ...}; a repeat gives the same
curl -s http://127.0.0.1:8080/api/jobs/<job_id>                     # anchor.status: pending, then committed
```

Check: the transaction via `explorer_tx_url` from `/api/network` (Pudge explorer); data of the Type ID output = JSON with `receipt.job_id`; three Stake
Cells under worker locks show on the explorer. Restart the coordinator: the same `tx_hash`, no second cell created.
