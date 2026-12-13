# Fixtures

`reference/<method>.json` are written by hand from the field list of the fnn v0.10.1 RPC reference
(README + `fiber-json-types`). They are NOT answers of a node; values are fake (repeated bytes).

`live/<method>.json` are answers recorded from a live v0.10.1 node on the test network by
`scripts/record-live.ts --no-coins` (needs running nodes; never part of `npm test`).
Format: `{ _source, node, request, response | error, more[] }`; `more` holds the other recorded calls of the
method. Identity values (node keys, peer ids, hashes, signatures, invoices, lock args) are masked while
recording: same length, prefix, charset and case, a two-character repeat inside. Equal real values give equal
masks. So sha256(preimage) = hash, bech32 checksums and key-to-peer-id relations do NOT hold in these files:
tests must never rely on them. `live/extra/` holds answers of methods the typed client does not have.

`src/fixtures.test.ts` decodes every file (main answer and `more`) and checks that no string value carries
an unmasked identity value (token entropy < 3.0). Missing in `live/` until stage 2 (needs coins):
`accept_channel`, `update_channel`, a successful `send_payment`.
