# Fixtures

`reference/<method>.json` are written by hand from the field list of the fnn v0.10.1 RPC reference
(README + `fiber-json-types`). They are NOT answers of a node; values are fake (repeated bytes).

`live/<method>.json` are answers recorded from a live v0.10.1 node on the test network by
`scripts/record-live.ts --no-coins` (stage 1) and `--pay` (stage 2: funded nodes, ready channels, a paid payment; it adds
to the stage 1 files) (needs running nodes; never part of `npm test`).
Format: `{ _source, node, request, response | error, more[] }`; `more` holds the other recorded calls of the
method. Identity values (node keys, peer ids, hashes, signatures, invoices, lock args) are masked while
recording: same length, prefix, charset and case, a two-character repeat inside. Within one recording run a real value keeps one mask; a later run
numbers its masks after the highest one already in `live/` (`scripts/mask.ts`), so a mask never stands for two values
in any file (the same real value may get a different mask in a later run). Non-loopback IP, `/ip6/` and `/dns` addresses become `203.0.113.N`, `2001:db8::N` and
`hostN.invalid` (the public Pudge bootnodes of the release config stay). So sha256(preimage) = hash, bech32 checksums and key-to-peer-id relations do NOT hold in these files:
tests must never rely on them. `live/extra/` holds answers of methods the typed client does not have.

`src/fixtures.test.ts` decodes every file (main answer and `more`) and checks that no string value carries
an unmasked identity value (token entropy < 3.0).
`accept_channel` is recorded as the live error only: a live node accepts on its own, there is no pending request to accept.
`live/paid-pair.json` is the one unmasked exception: a real preimage and payment hash of one settled 10 CKB payment on Pudge, kept so the AC-1 known-answer test (SHA-256(preimage) = payment_hash) has a real pair, which masked files cannot give. A settled preimage gives no power over funds, and the pair does not identify our nodes.
