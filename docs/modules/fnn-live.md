# fnn: live probe, recorder, channels

A stand with real nodes: [coordinator-live.md](coordinator-live.md).

Owner unwinned, paths `packages/fnn/`. Topology and channel script: `docs/modules/infra.md`.

## Confirmed by the live probe (v0.10.1, Pudge, 2026-12-13)

- Numbers in responses are `0x` hex (amounts, time, counters); pubkey is hex without `0x`; a request is `params: [object]`, or `[]` without parameters. Errors: code `-32000`, `message` only, no `data`.
- `node_info` also has `default_funding_lock_script` (L1 lock: secp256k1-blake160, args 20 bytes), `features`, `commit_hash`. `addresses` is empty until the node announces a public address: `connect_peer` only with the full address `/ip4/127.0.0.1/tcp/<port>/p2p/<PeerId>` (PeerId is in the start log). `list_peers` shows 2 bootnode peers; an incoming peer's address has an ephemeral port.
- `new_invoice` (request has `expiry`, `hash_algorithm: sha256`): `invoice.signature` is a string, `data.attrs` are `description`, `expiry_time`, `final_htlc_minimum_expiry_delta`, `hash_algorithm`, `payee_public_key`. `parse_invoice` on another node does return the payee key.
- `send_payment` without a channel: immediate error `Send payment error: Failed to build route, Insufficient balance: max outbound liquidity 0 is insufficient, required amount: <n>`, and `get_payment` by hash gives a `Failed` session with the same `failed_error`, `fee 0x0`, `payment_preimage: null`. Unknown hash: `InvalidParameter: Payment session not found: Hash256(0x…)`.
- `list_channels`: `only_pending` with `include_closed` gives a "mutually exclusive" error; `channel_outpoint: null` before funding. While negotiating (`list_channels.json`, `more`): the opener sees it without flags, state `NegotiatingFunding`, `state_flags` empty, `node_info.channel_count` = `0x1` (`node_info.json`, `more`); the acceptor sees it only with `only_pending` (`is_acceptor: true`).
- `open_channel` without coins does NOT fail: with an amount ≥ the minimum it creates `NegotiatingFunding` returning `temporary_channel_id`; the acceptor keeps an entry with `is_acceptor`, `enabled: false`. Minimum channel amount: 100 CKB (10 000 000 000 shannon); less gives the error `The funding amount … should be greater than or equal to`.
- Sources (`config.rs`): channel auto-accept when the incoming amount ≥ 100 CKB; the acceptor contributes 100 CKB. Opener balance = amount − its ~100 CKB reserve.

- Sources only, unchecked live: `tlc_expiry_delta` is in milliseconds; `funding_tx` = first 32 bytes of `channel_outpoint`; errors: self-payment `allow_self_payment is not enabled, can not pay to self`, expired invoice `invoice is expired`, repeated invoice hash `invoice already exists`.
- `abandon_channel({channel_id})` (raw call, `live/extra/abandon_channel.json`): removes a fresh temporary channel (`null`); it leaves the normal list and stays in `only_pending`. Old opener entries are failed opens (`Closed` + `FUNDING_ABORTED`), final, not removable via RPC. The accepting node's entry is an in-memory incoming request: the node drops a peer's pending incoming requests on disconnect and restart (`fiber/network.rs`); at the end the recorder disconnects and reconnects Artist and Hub.
- Masking (`scripts/mask.ts`): within one run a value keeps one mask; the next run numbers after existing files, so one value may get different masks across runs, but no mask stands for two values; a number above the alphabet capacity is an error; any non-loopback IP, `/ip6/`, `/dns` → `203.0.113.N`, `2001:db8::N`, `hostN.invalid` (release bootnode excepted). Links sha256(preimage) = hash, bech32 sums of the invoice, node key → peer id are not kept.`chain_hash`, `code_hash` are public constants, masked for the entropy rule.
- Recorder `scripts/record-live.ts --no-coins|--pay <node dir>` (env: `FNN_{ARTIST,HUB,W1}_RPC`, `CKB_RPC_URL=https://testnet.ckbapp.dev/`): both modes run only on Pudge (node `chain_hash` = `PUDGE_CHAIN_HASH` = `get_block_hash 0x0` at `CKB_RPC_URL`); `--no-coins` also refuses if a channel is ready/funded or ≥ 100 CKB sit under the node lock (read-only `get_cells_capacity`); any doubt, including a timeout, means refusal. `send_payment`, `open_channel`, `accept_channel` go only via `guarded()` (a check before each). `--pay` appends records to stage 1 files.
- The indexer lags: `list_channels` balance right after a payment may be below the real one.
- The `ckb/key` key is 64 hex without `\n`, encrypted at start (77 bytes); RPC has no authorization.

## Channels and topology (task 920.23)

- A peer is dialed only via `/ip4/<ip>/tcp/<port>/p2p/<PeerId>`; `connect_peer` returns once the dial is queued, reporting no failure (sources). `open_channel` before the peer's Init fails; the script waits for peers in `list_peers`, then opens.
- `peerIdOf`: base58(0x12 0x20 ‖ SHA-256(compressed pubkey)), matches all live `list_peers` pairs of three nodes.
- A failed open's record is visible only with `only_pending`: `Closed` + `FUNDING_ABORTED`, `local_balance` = amount, `is_public: false`, fee 0 (`list_channels.json`, `more`). The acceptor's record is `NegotiatingFunding`, `is_public: false`, fee 0 (FakeFnn is the same).

## Stage 2: coins, channels, payment (2026-12-14)

Source: [ф] fixture, [ж] node log, [з] script measurement 14.12 outside the repo, [р] calculation.

- **ccc** [з] (`@ckb-ccc/ccc`): `Transaction.from({outputs:[],outputsData:[]})`, `addOutput({capacity: fixedPointFrom("1010"), lock})`, `completeInputsByCapacity`, `completeFeeBy(signer, 1000)`, `signer.sendTransaction` → hash; `getTransaction().status` = `committed` in ~30 s. One transaction for three nodes: fee 682 shannon.
- **Amounts** [ж]: 1010/1010/110 was not enough: `can not create change cell, left capacity=9.99999645` (change ≥ 61 CKB needed); enough: artist 1110, hub 1010, w1 210. The acceptor locks 100 CKB, its channel balance is 0, opener's is amount − 100 [ф `list_channels.json`]. Its only cell goes to the first funding: a second accept gives `need more capacity, value=100.0`, no retry, the channel disappears [ж]: open channels one at a time.
- **To `ChannelReady` on both sides** [з]: artist→hub 63 s, hub→w1 ~120 s, hub→w2 55 s, hub→w3 ~2 min; states `NegotiatingFunding` → `CollaboratingFundingTx` → `AwaitingTxSignatures` → `AwaitingChannelReady` → `ChannelReady` [з].
- **Fee** [ф `list_channels.json`]: 50000 on the hub side in hub→wi, other sides 1000. `announce_private_addr` not needed [з].
- **Payment, 10 CKB** [ф `send_payment.json`, `get_payment.json`]: response `Created` (`preimage: null`, `fee` computed), then `Inflight` → `Success` in 233 and 285 ms by fixture timestamps (1–3 s is the poll interval, not duration), `payment_preimage` comes with `Success`. Fee exactly 5 %: 50 000 000; 1 000 000 001 → 50 000 001 = ceil [ф].
- **Limit** [ф, `more`]: without `max_fee_rate` (default 5), with 49, with `max_fee_amount` 49 999 999 at 50: `Send payment error: Failed to build route, PathFind error: no path found`, session `Failed`, `fee 0`. Needs `max_fee_rate ≥ 50` AND `max_fee_amount ≥ ceil(amount × 0.05)`: SPEC §4.4 (only `max_fee_amount`) does not pass through Hub.
- **Repeated hash**: after `Failed` a new session, it passed [ф, `send_payment.json`: a refusal then an accepted request with the same invoice]; after `Success`: `InvalidParameter: Payment session already exists: Hash256(0x…) with payment session status: Success` [ф]. `timeout_seconds` 1 accepted, payment passed [ф, `timeout: 0x1`]; firing was not triggered.
- `update_channel` → `null` [ф]; `accept_channel` with unknown id → `Invalid parameter: No channel with temp id Hash256(0x…) found` [ф]: the node accepts by itself.
- **Five nodes, phase A (920.52)** [з]: w2 (RPC 18527), w3 (18627); hub→w2 and hub→w3 300 CKB each, fee 50000; for two opens hub needs 760 CKB on L1, w2/w3 210 each. 10 CKB payments to w2 and w3: fee 50 000 000, ~0.5 s. The route to w3 appeared late: first payment `no path found`, passed minutes later (the graph learns slowly).
