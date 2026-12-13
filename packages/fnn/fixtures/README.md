# Fixtures

`reference/<method>.json` are written by hand from the field list of the fnn v0.10.1 RPC reference
(README + `fiber-json-types`). They are NOT answers of a node; values are fake (repeated bytes).

`live/<method>.json` is for recorded real answers (AC-0.2), added by the live-probe task. Same format:
`{ "request": ..., "response": ... }`. `src/fixtures.test.ts` runs every file of both directories through
`checkFixture`; AC-0.2 requires one file per method in `live/`.
