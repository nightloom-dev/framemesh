# `fnn` v0.10.1 RPC contract

The JSON-RPC surface of `fnn` v0.10.1 that Framemesh uses (SPEC §2.2, §2.3). Owner is unwinned; a change needs an ADR
accepted by both leads. The contract is the types in `packages/fnn/src/types.ts`, the code in `client.ts`, `codec.ts`, `errors.ts` and the live
fixtures in `packages/fnn/fixtures/live/` (v0.10.1 responses on Pudge, values masked); this file summarizes what the code
does now, with no new decisions.

## Transport

- JSON-RPC 2.0 over HTTP `POST`, `content-type: application/json`, no authorization. The default address in SPEC §2.2 is
  `127.0.0.1:8227`; it is not exposed outside (SPEC §3.3, AC-16).
- The client does not know a default address: `createFnn(url, opts)` takes the URL from the caller (coordinator, worker and
  `setup-channels` read it from `FNN_<ROLE>_RPC`, roles artist, hub, w1, w2, w3; coordinator requires an http(s) URL).
- Request body: `{"jsonrpc":"2.0","id":<n>,"method":…,"params":…}`. `params` is always an array: `[]` for methods with no
  parameters, otherwise an array of one object `[{…}]`. `id` is a counter from 1 per client instance; the response must
  match it.
- Fields with `undefined` are left out of the request. No retries; coordinator controls the `get_payment` poll pause.
- Request timeout is `timeout_ms`, default 10 000 ms (`DEFAULT_TIMEOUT_MS`); there is its own cancel via `signal`.
- A successful response is only HTTP 200 with a JSON body.

## Formats and units

| What | On the wire | In the typed layer |
| --- | --- | --- |
| numbers (amounts, counters, time, fees) | `0x` + hex with no leading zeros, zero is `0x0` | `number`, integer up to 2^53; more is `FnnRangeError` |
| amounts | shannon (1 CKB = 10^8 shannon) | `Shannons` (integer) |
| hashes and channel id, `payment_hash`, `payment_preimage`, `chain_hash` | `0x` + 64 hex | `Hex`, lower case |
| node pubkey | 66 hex **without** `0x` (as the node prints it) | `node_id` (`peer_node_id` on a channel, `payee_node_id` on an invoice): `Hex` with `0x`; sent in a request without `0x` |
| `channel_outpoint` | 36 bytes hex (tx hash ‖ index) or `null` | `Hex` or `null`; `funding_tx` = first 32 bytes |
| time (`created_at`, `last_updated_at`, `data.timestamp`) | hex number, ms | `number` |
| invoice | string `invoice_address` (currency `Fibt` on Pudge) | `string` as is |
| peer id | not in `node_info` (`addresses` is empty); in `list_peers` it is the tail of `address` (`/ip4/…/tcp/…/p2p/<PeerId>`) | `string` from `peerIdOf(node_id)` |

Hashes, ids and pubkeys are accepted in any case, with or without `0x`, length is checked; numbers only with `0x`. `bigint` does not
leave the module: `readQuantity` (`hex.ts`) reads through `BigInt` only to check the range.
Invoice attributes arrive as a list of single-key objects (`{"description": …}`); the code reads `description`,
`hash_algorithm` (no attribute: `ckb_hash`), `payee_public_key`, `expiry_time`, `udt_script` (presence only).
A repeat of any of the ten forbidden attributes (`SINGLE_ATTRS`) is `FnnDuplicateAttrError`. Currencies: `Fibb`, `Fibt`, `Fibd`.

## Methods

All 11 client methods match the SPEC §2.3 list. The fixture is `fixtures/live/<method>.json`; its `request` is the first
element of `params` (`packages/fnn/scripts/record-live.ts`); for methods with no parameters it is `{}`, while `[]` went on the wire.
"Who calls" is working code; `record-live.ts` calls all methods to record fixtures.

| Method | Who calls (by code) | Parameters the client sends | Response fields the client reads |
| --- | --- | --- | --- |
| `node_info` | coordinator (health), worker (own `node_id`), `setupChannels`, `dev-stand.ts` (`chain_hash` check) | none | `version`, `pubkey`, `addresses`, `chain_hash`, `tlc_fee_proportional_millionths`, `channel_count`, `peers_count` |
| `connect_peer` | `setupChannels` | `address`, `pubkey`, `save` (whichever are set) | response is empty (`null`), not read |
| `list_peers` | `setupChannels`, coordinator (network) | none | `peers[].pubkey`, `peers[].address` |
| `open_channel` | `setupChannels` | `pubkey`, `funding_amount`, optional `public`, `tlc_expiry_delta`, `tlc_min_value`, `tlc_fee_proportional_millionths` | `temporary_channel_id` |
| `accept_channel` | nobody (`setupChannels` does not call it) | `temporary_channel_id`, `funding_amount`, optional `tlc_fee_proportional_millionths` | `channel_id` |
| `list_channels` | `setupChannels`, coordinator (network, health, `balances`) | optional `pubkey`, `include_closed`, `only_pending`; with no arguments `[{}]` is sent | per channel: `channel_id`, `pubkey`, `is_public`, `enabled`, `channel_outpoint`, `state.state_name`, `local_balance`, `remote_balance`, `offered_tlc_balance`, `received_tlc_balance`, `tlc_fee_proportional_millionths` |
| `update_channel` | by hand; `setupChannels` only advises | `channel_id`, optional `enabled`, `tlc_expiry_delta`, `tlc_minimum_value`, `tlc_fee_proportional_millionths` | response is empty, not read |
| `new_invoice` | worker | `amount`, `currency`, optional `description`, `payment_preimage`, `hash_algorithm`, `expiry` (seconds) | `invoice_address`, `invoice.currency`, `invoice.amount`, `invoice.signature` (presence only), `invoice.data.payment_hash`, `.timestamp`, `.attrs` |
| `parse_invoice` | coordinator (`check` before payment) | `invoice` | same as in `new_invoice`, without `invoice_address` (the client fills in the parsed string) |
| `send_payment` | coordinator (artist agent) | `invoice`, `max_fee_amount`, optional `max_fee_rate`, `timeout` (seconds) | `payment_hash`, `status`, `payment_preimage`, `fee`, `failed_error`, `created_at`, `last_updated_at` |
| `get_payment` | coordinator (`check`, poll) | `payment_hash` | same fields as `send_payment` |

Payment fee: the node pays no more than `min(max_fee_amount, ceil(amount × max_fee_rate / 1000))`. Coordinator sends both
limits (`feeLimits`): `max_fee_amount` from settings, `max_fee_rate` not below 50 per mille.
`send_payment` and `get_payment` answer in one shape, the decoder is shared (`decodePayment`).

## States the code relies on

Payment (`status`): `Created`, `Inflight`, `Success`, `Failed`; any other status is `FnnShapeError`.

| Status | What coordinator does (`payments.ts`) |
| --- | --- |
| no session (`get_payment` returned error -32000) | counted as "no session", the payment is sent |
| `Failed` | `failed_error` text to the log, the frame attempt is refused; on a retry of the same attempt it pays again |
| `Created`, `Inflight` | waits, polls with a pause; a warning to the log when the threshold passes, not counted as an outcome |
| `Success` | `paidPreimage`: takes `payment_preimage`; `Success` without it is `FnnShapeError`; the frame key does not get into error texts |

Channel: the code compares `state.state_name` via `isChannelReady` (ignoring case and underscores, matches `channelready`).
Ready is `ChannelReady`; `Closed` is excluded from "waiting" channels in `setupChannels`; everything else counts as
"in progress". Fixtures contain `NegotiatingFunding`, `ChannelReady`, `Closed`; `state_flags` of the first and
last is a string (for `Closed` it is the reason), `ChannelReady` has no such field; the client does not read it.

## Errors

| Case | Class | Fields |
| --- | --- | --- |
| `error` object in a JSON-RPC response | `FnnRpcError` | `code`, `data`; text `fnn rpc error <code>: <message>`; a non-number code is 0 |
| HTTP status not 200 | `FnnHttpError` | `status` |
| body is not JSON, `id` is not ours, neither `result` nor `error` | `FnnBadBodyError` | |
| no response within `timeout_ms` | `FnnTimeoutError` | `timeout_ms` |
| connection failed (refused, DNS, reset) | `FnnNetworkError` | |
| JSON is valid, response shape is wrong (field, status, currency, hex of wrong length) | `FnnShapeError` (attribute repeat is `FnnDuplicateAttrError`) | field path in the text |
| number in a response above 2^53; in a request not an integer, negative or above 2^53 | `FnnRangeError` | |
| cancel from outside | the signal reason as is | |

All classes inherit `FnnError`; tell them apart by `instanceof`. Texts contain no request parameters or response bodies, except
two: `FnnRpcError` carries the node `message` as is (in recorded ones, the `Hash256(…)` of a payment or temporary channel),
`FnnRangeError` carries the number itself.
Live node errors in the records are always code `-32000`, told apart only by the `message` text. Recorded: too small a
`funding_amount` for `open_channel` (minimum 100 CKB, `CHANNEL_MIN_FUNDING_SHANNONS`), an unknown payment session in
`get_payment`, an unknown temporary channel in `accept_channel`; for `send_payment`, a repeat on the same hash ("Payment
session already exists") and a route failure ("Failed to build route": "no path found", "Insufficient balance"). After a
route failure the node still has a session: `get_payment` on that hash answers `Failed` with the same text in
`failed_error`. Coordinator does not count a `send_payment` error as an outcome: it takes the outcome from `get_payment` (no session
for `SEND_GRACE_MS` = 30 s is a refusal).
The code matches text in exactly one place: on `open_channel`, `setupChannels` repeats the call once if the message
contains `feature not found` (the peer is already in the list but has no Init yet). Coordinator decides by **code**: `-32000` from
`get_payment` means "no session", from `parse_invoice` it is the invoice's fault (as are `FnnRangeError`, `FnnDuplicateAttrError`).

## Differences from SPEC 2.3 and what is not checked

Differences:
- SPEC names the `node_info` fields `node_id` and "addresses"; on the wire the field is `pubkey` (without `0x`), `addresses` is
  empty in live responses. The client renames it to `node_id`.
- SPEC: `connect_peer` also Hub ↔ a public Pudge node; `setupChannels` connects only Artist→Hub and Hub→Wi.
- SPEC "Who calls": `list_peers` is health, `list_channels` is Pause and rebalance, `send_payment` is rebalance. In the code
  health calls `node_info` and `list_channels`, Pause does not go to the node, there is no `scripts/rebalance.ts` file.
- SPEC: `new_invoice` returns `invoice` and `payment_hash`; on the wire there is no top-level `payment_hash`, it is in
  `invoice.data.payment_hash`; the invoice string is the top-level `invoice_address`, and `invoice` is the parsed object.
- SPEC: `send_payment` with `{invoice, max_fee_amount}`; the client also supports `max_fee_rate` and `timeout`, coordinator always sends
  `max_fee_rate` (without it the 0.5% limit applies, and Hub takes 5%).
- SPEC: `funding tx` in `list_channels`; on the wire it is `channel_outpoint`, the client extracts the tx hash itself.
- SPEC: `accept_channel` "only if the node does not accept the channel itself"; the code never calls it.
- SPEC has no `abandon_channel`; its response is recorded in `fixtures/live/extra/`, there is no typed method.
- A comment in `isChannelReady` expects `ChannelReady` "in stage 2"; it is already in the live fixtures.

Not checked or not covered:
- `accept_channel`: only a live error exists; there is no successful response in the records (the node accepts the channel itself).
- `open_channel`: the live fixture has a success at 100 CKB; the code does not send `public`, `tlc_expiry_delta`, `tlc_min_value`,
  they are not in the records. The fixture does not show the Hub fee (50000) on `open_channel`; `update_channel` is recorded with this
  value.
- `connect_peer` is recorded only with `address`, `list_channels` only without `pubkey`: `pubkey` and `save` are not in the records.
- Channels in states other than the three named have no live record; closing a channel via RPC is not covered by the client.
- Fields the node sends but the client does not read: `is_acceptor`, `is_one_way`, `pending_tlcs`, channel `created_at`,
  `custom_records`, `features`, `udt_cfg_infos`, `default_funding_lock_script` and others; their format is not part of the contract.
- All of this refers to `v0.10.1`; `v0.11.0-rc*` is deliberately not used (SPEC §2.2).
