# ADR-0016: Coordinator HTTP shell on `node:http`, without Fastify

- Status: accepted
- Date: 2026-12-14
- Machine/author: unwinned (coordinator module)
- Task: framemesh-920.62 (M1 architecture audit); code: framemesh-920.19

## Context

SPEC §3.1, in the Backend row, names "Node 22 + TypeScript, Fastify + `ws`". The coordinator shell
(`apps/coordinator/src/server.ts`, framemesh-920.19) is written on `node:http`; Fastify is in neither the manifests nor
`deps.allow`. ADR-0004 decided only `ws` and `@ckb-ccc/ccc`; dropping Fastify was never recorded, as the
M1 architecture audit found. SPEC §1.2 rule: simple code without needless dependencies. The HTTP surface is small and fully
defined by the `@framemesh/protocol` contract: about ten `/api/...` paths and two sockets.

## Options

1. Fastify, as in SPEC: router, JSON parsing, body limit and schemas out of the box. Cost: a new dependency with
   transitive ones (download and a line in `deps.allow`), the `@fastify/multipart` plugin for a single route, and
   the `ws` sockets still have to be attached to the same server by hand.
2. `node:http` plus our own thin layer: a path table, body reading with a limit, hand-written field checks.

## Decision

Option 2. Coordinator stays on `node:http`; Fastify is not added to the project. This records a decision already made in
framemesh-920.19; this ADR changes no code. Only a human changes SPEC: the §3.1 row stays as is,
the discrepancy is recorded here and in `ARCHITECTURE.md` (stack).

## Consequences

Coordinator does itself what Fastify would provide; tests are `server.test.ts`, `upload.test.ts`, `limits.test.ts`;
the URL length limit, server timeouts and the absence of CORS headers have no test yet:

- Routing: the `allRoutes` table in `server.ts`, path regex → handlers by method. No path: 404;
  no method: 405 with an `Allow` header. URL longer than 2048 characters: 400.
- Body limit: `readBody(req, limit)` in `server.ts`: JSON up to 4 KiB (`MAX_JSON_BYTES`), frame ciphertext up to
  `MAX_BLOB_BYTES`; past the limit reading stops and the response is 413.
- Body validation: by hand, fields and ranges; `POST /api/jobs` has an exact field set
  (`docs/modules/coordinator-http.md`). No schemas or type generation; response shapes are contract types via `satisfies`.
- Multipart (`.blend` upload): `upload.ts`; the body is read by `readCapped` with a limit (first `content-length`,
  then a byte count; past the limit 413; body not received within 60 s: the connection is dropped), parts are checked before parsing,
  parsing uses Node 22's built-in `Request.formData()`, no package.
- Rate limiting: `limits.ts` (a window per client key).
- Server timeouts: `requestTimeout` 60 s and `headersTimeout` 15 s in `createServer`.
- Errors: `HttpError` with a status; anything else is a 500 with no details exposed and a log line.
- No CORS headers: Caddy serves Studio and the API from one origin.

Other:

- Invariants: none new.
- Dependencies (`deps.allow`): unchanged.
- Affected modules and contracts: only `apps/coordinator`; the `@framemesh/protocol` contract does not change.
- A new route is a table row with its own body limit: today the body is read only via `readBody` (`server.ts`)
  or `readCapped` (`upload.ts`), and both take the limit as a required argument; nothing checks that new code does not read `req`
  itself.
- Going back to Fastify needs a separate ADR; the trigger is a noticeable growth in routes or validation rules.
