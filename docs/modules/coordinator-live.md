# coordinator: stand with real fnn nodes (framemesh-920.52, 2026-12-14)

Job results on a laptop: five real fnn nodes on Pudge instead of `FakeFnn`, the real coordinator, three workers, real Blender 4.5.17. No real ids here (they are in `live-notes.md` outside the repo). Laptop load during the measurement: 8 cores, load average ~10 (other agents ran tests): render time is inflated, payment time is not.

## How to run

`FNN_{ARTIST,HUB,W1,W2,W3}_RPC` (all five) + `NETWORK_JSON` (the file written by `npm run setup-channels`) + `BLENDER_BIN`: `node apps/coordinator/scripts/dev-stand.ts --no-web`. Without `FNN_*_RPC` the stand stays fake (default, for e2e); some of the variables set is an error listing the missing ones. Before the first process the stand asks all five nodes for `node_info`: any node not on Pudge (`chain_hash`) or not answering means refusal, nothing is started. `NetworkInfo.simulated` = `true` only for the fake network; the real stand rejects a file with `simulated`; `/api/network` returns the field as is.

## Nodes after restart (step 1)

Nodes w2/w3 were started by `start-node.sh` without `connect_peer`, artist/hub/w1 were restarted by someone: the hub's `list_peers` returned all four peers by itself, four channels `ChannelReady` and `enabled` on both sides, a 1 CKB payment to each worker passed on the first try (fee 5 000 000 shannon, 0.32 s). The node reconnects by itself from saved addresses; on the server after a restart it is enough to wait for the hub's peers and channel states before the first payment.

## setup-channels live

Channels exist: the script recognized all four, opened nothing, wrote the correct `network.json`, 1.0–1.2 s, two runs in a row. Server lesson: three hub opens at once lose the race for the single cell — now strictly one at a time (see `infra-channels.md`, items 3 and 5; FakeFnn `singleCell` repeats the refusal).

## Job, frame price 100 000 shannon (0.001 CKB), fee limit 6 000

| | 8 frames | 24 frames |
| --- | --- | --- |
| All frames PASS, payment failures and retries | 0 / 0 | 0 / 0 |
| Whole job time (creation → `job_done`) | 49 s | 235 s |
| From `frame_encrypted` to `frame_paid`, ms (min / typical / max) | 509 / 520 / 587 | 512 / 530 / 1063 |
| Fee per frame | 5 000 (exactly 5 %) | 5 000 |
| Peak simultaneous Blender processes | 3 | 3 |
| Peak RSS of one Blender | 297 MiB | 302 MiB |
| Peak sum of Blender RSS (3 pcs) | 729 MiB | 747 MiB |
| Peak RSS of coordinator | 126 MiB | 136 MiB |
| Peak RSS of one worker (node) / of three | 108 / 321 MiB | 113 / 335 MiB |

A payment per frame takes ~0.5 s (does not matter with a frame deadline in seconds). One outlier of 1.06 s on 24 frames, no retry. Memory of the five fnn nodes: ~45–66 MiB RSS each. For a 4 GiB server: coordinator ~150 MiB, three workers ~340 MiB, three Blender ~750 MiB (300 MiB each), five fnn nodes ~300 MiB — about 1.6 GiB together; Blender is one per frame at a worker, and at the coordinator too for references, peak three at once (a worker holds one frame). A sensible memory limit for a Blender container is from 400 MiB.

## Channels before and after (sender side local CKB)

| Channel | before 8 | after 8 | after 24 (32 total) |
| --- | --- | --- | --- |
| artist→hub | 770.8500 | 770.8416 | 770.8164 |
| hub→w1 | 99.000 | 98.997 | 98.989 |
| hub→w2 | 189.000 | 188.997 | 188.989 |
| hub→w3 | 189.000 | 188.998 | 188.990 |

`/api/health` after the jobs: `ok`, all checks of nodes, channels, balances, workers and Blender `ok`.

## Channel spending and rebalance

Per frame: artist loses price + fee = 0.00105 CKB, channel hub→wi loses the price 0.001 CKB; 5 % stays with the hub in channel artist→hub (on its side, not available to workers). Over 32 frames: artist −0.0336 (32 × 0.00105), hub→w1/w2/w3 −0.011/−0.011/−0.010 (total 0.032 = 32 × 0.001). Enough: artist→hub 770 CKB — ~730 000 frames; hub→w1 99 CKB — 99 000 frames of this worker; hub→w2/w3 189 CKB — 189 000 each. There are three workers and work is split equally: the channel to w1 runs out first, after ~297 000 job frames in total (~12 000 jobs of 24 frames). Rebalance is needed later and only for the hub-to-worker channels (top up the hub's local side); at a price of 1 CKB per frame the same channels run out 1000 times faster (w1 — after ~300 frames in total). `/api/health` thresholds: `ARTIST_MIN_BALANCE_SHANNONS` (default price × 24 frames) and `HUB_WORKER_MIN_BALANCE_SHANNONS` (frame price): health turns red when a channel cannot afford the next frame or job.

## What matters for the server install

- Open channels one at a time (the script now does so); after a crash run it again — it finishes the job.
- Hub: for 4 channels (receiving 100 + 3 × 300 CKB) and change ≥ 61 CKB it needs ≥ ~1060 CKB in one cell; w1–w3 — ≥ 165 CKB each; see `infra-channels.md`.
- `max_fee_rate` ≥ 50 is set by the coordinator itself (`payments.ts`); the invoice check accepted the real invoices.
- The route to a new worker appears in the artist's graph a few minutes after `ChannelReady`: the first payment right after opening a channel may give `no path found`.
