# Module fnn

- Owner: unwinned (see OWNERS)
- Paths: packages/fnn/
- Contracts: docs/architecture/contracts/protocol.md, docs/architecture/contracts/fnn-rpc.md
- Related ADR: ADR-0003

## Purpose

A thin JSON-RPC client for `fnn` v0.10.1 on `fetch` (SPEC §2.2) and `FakeFnn`, an in-memory node for unit tests. No dependencies, reads no environment.

## Public API

- `createFnn(url, { timeout_ms?, signal?, fetch? })` → `Fnn`: one function per method. Fields are snake_case, amounts are integer shannon, ids are `Hex` (the node prints a pubkey without `0x`; we normalize). `createRpc` is the raw call. Numbers on the wire: `0x`, no leading zeros, zero is `0x0`.
- Errors (by `instanceof`): `FnnRpcError` (code, data), `FnnHttpError`, `FnnBadBodyError`, `FnnTimeoutError`, `FnnNetworkError`, `FnnShapeError` (its subclass `FnnDuplicateAttrError`: a repeated invoice attribute kind, which the node builder does not allow, all ten), `FnnRangeError`. No retries; error texts carry no request parameters (the frame key).
- `send_payment({ invoice, max_fee_amount, max_fee_rate?, timeout_seconds? })`. Fee limit = min(`max_fee_amount`, ceil(amount × `max_fee_rate` / 1000)), default rate 5; a hop with 5 % needs `max_fee_rate >= 50` AND `max_fee_amount >= ceil(amount × 0.05)` (live 14.12: without this, `PathFind error: no path found`; the fee is exactly ceil(amount × 5 %)).
- `Invoice` carries `created_at_ms` (`data.timestamp`, required), `signed` (has `signature`; `parse_invoice` also accepts unsigned ones) and `has_udt_script`.
- `paidPreimage(payment)` is the frame key from `Success`; a missing field is an error (SPEC §4.4). `isChannelReady(channel)`.
- `peerIdOf(node_id)`: PeerId = base58(0x12 0x20 ‖ SHA-256(compressed pubkey)), matched 12 of 12 live `list_peers` pairs. `setupChannels`, `parseSetupEnv` are the logic of `scripts/setup-channels.ts` (see infra.md).
- `rebalance(cfg)` → `{ needed, artist_before, artist_after, workers[{ role, outcome: paid|skipped|failed, amount, fee, reason? }] }`: if Artist's `local_balance` in its only ready channel to Hub is < `minBalance` (or `force`), w1..w3 pay in turn to an Artist invoice (`sha256`, like frame invoices) through Hub: `amount = floor((local − keep) × 10⁶ / (10⁶ + hubFeePpm))` (BigInt), no more than Hub can still forward (Artist `remote_balance` minus paid and stuck); `max_fee_amount` = Hub fee `ceil(amount × hubFeePpm / 10⁶)`, rate from `feeLimits` (≥ 50). No channel to Hub, or two of them: the worker is `skipped`, for Artist it is `RebalanceError`. The outcome comes only from `get_payment`: a `send_payment` or `get_payment` error is not an outcome; "no session" at the wait limit (60 s) is `failed` "node did not start the payment"; a payment still running at the limit is `failed` "may still go through". `artist_after` is read from the node (`null` if the read failed). `dryRun` pays nothing. `parseRebalanceEnv`: `FNN_<ROLE>_RPC`, `HUB_FEE_PPM`, threshold `ARTIST_MIN_BALANCE_SHANNONS` (empty: frame price × 24, as in health). The script `npm run rebalance [-- --force] [--dry-run]` is run by the operator when no jobs are live; an unknown flag exits 1 with no payments; exit 0 if no payment failed; output has only roles and amounts, a node error is `safeNodeText(e)`: class, JSON-RPC code and text through `maskNodeText` (`<masked>` in place of multiaddrs, IPv4/IPv6 with port, peer ids and runs of ≥16 letters and digits that contain both: hex with `0x`/`0X` and without, `ckt1…`, `fibt…`; decimal numbers stay; one line, ≤300 chars); `setup-channels` does the same, its own `SetupError`s go through `maskNodeText`. `feeLimits(amount, maxFee)`, `MIN_FEE_RATE_PER_MILLE` are the `send_payment` fee limits.
- `@framemesh/fnn/fixtures` (tests only): `FakeFnn`, `checkFixture`, `loadFixture` (`node:fs`).

## FakeFnn (from v0.10.1 sources and live recordings)

`new FakeFnn({ autoSettle?, now?, failOpens?, deferConnections?, initLag? })`; `addNode(name, { fee_ppm, currency, addresses, unreachable })` → `Fnn`; `addChannel(a, b, { a, b })`; `settle`, `fail`, `markReady`, `connectPending`, `balance`, `totalBalance`, `nodeId`. Like a live node: `addresses` is empty; `connect_peer` only by `/ip4/…/tcp/…/p2p/<PeerId>` (by `node_id` alone it refuses until the address is known), an unreachable or unknown peer silently gets no link; `deferConnections`: the peer is visible after `connectPending()`; `initLag`: the peer is visible before Init, the first `open_channel` to it fails with `feature not found`; `open_channel` (from 100 CKB, peer connected) at once returns a temp id, the channel is `NegotiatingFunding` until `markReady(id)` (opener balance = amount − 100 CKB, acceptor 0); the acceptor's entry in `only_pending` is not public, fee 0; `failOpens` leaves `Closed`. `accept_channel` with any id: `No channel with temp id … found`. Only `sha256`, one hop.

- `send_payment` reserves the amount and fee; `settle` moves balances, `fail` releases the reserve. Hop fee = ceil(amount × ppm / 10⁶). ASSUMPTION, not checked live: "max outbound liquidity" in the refusal is the largest single-channel balance of the payer (on a live node it may be the sum of channels).
- No route, not enough balance, fee above the limit: session `Failed`, text like live `…PathFind error: no path found`; an expired invoice or foreign currency is also `Failed`. A repeated hash is allowed only after `Failed`, otherwise `InvalidParameter: Payment session already exists: Hash256(…)`; an unknown hash is `InvalidParameter: Payment session not found: Hash256(…)`.

## Fixtures (AC-0.2)

`fixtures/reference/<method>.json` are written by hand, not node responses. `fixtures/live/<method>.json` were recorded from a live node on 2026-12-13 by the script `packages/fnn/scripts/record-live.ts` (outside `npm test`): `{_source, node, request, response | error, more[]}`; errors are a JSON-RPC object. Identifiers (keys, peer ids, hashes, signatures, invoices, lock args) are masked when recorded: same length, prefix, alphabet and case, the rest is a repeat of two characters; within one run a value keeps one mask, the next run numbers after the files already there (`scripts/mask.ts`): a mask never stands for two values; one value in different runs may get different masks; non-loopback IP/`/ip6/`/`/dns` are documentation addresses; numbers, statuses and error texts are real. A test keeps the entropy of tokens ≥16 chars below 3.0. A clean `list_peers` before `connect_peer` is after `disconnect_peer`. All SPEC §2.3 methods are recorded (stage 2 is `record-live.ts --pay`, it appends records to the stage 1 files; the main sample is the last successful one): `send_payment` (`Created`, 5 %; `more` has the refusal without `max_fee_rate` and a repeat after `Success`), `get_payment` (`Failed`, `Inflight`, `Success` with preimage), `update_channel`, `list_channels` with ready channels and records after `abandon_channel`; `accept_channel` is error only (the node accepts by itself).

## Confirmed by the live probe

All confirmed facts (formats, errors, the 100 CKB minimum, the `ckb/key` key, the recorder and its guard, record masking) are in [fnn-live.md](fnn-live.md).

## Not confirmed

`timeout_seconds` firing (the payment takes 2 s), a successful `accept_channel` (needs a node without auto-accept), `payment_preimage` after a node restart, L1 capacity of the funding cell (in practice: change ≥ 61 CKB and another 100 CKB for the acceptor, see fnn-live.md).

## Running a node locally

`umask 077`; in the node directory `<dir>/ckb/key` is `openssl rand -hex 32 | tr -d '\n'`; `<dir>/config.yml` is a copy of the release `config/testnet/config.yml`, with `fiber.listening_addr` = `/ip4/127.0.0.1/tcp/<peer-port>`, `rpc.listening_addr` = `127.0.0.1:<rpc-port>`. The key password is `FIBER_SECRET_KEY_PASSWORD` from `node.env` (`set -a; . node.env; set +a`).

```
RUST_LOG=info nohup <fnn> -c <dir>/config.yml -d <dir> > <dir>/fnn.log 2>&1 & echo $! > <dir>/pid
```
