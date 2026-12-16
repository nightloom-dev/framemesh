# Module worker

- Owner: unwinned (see OWNERS)
- Paths: apps/worker/
- Contracts: docs/architecture/contracts/protocol.md
- Related ADRs: ADR-0003, ADR-0005

## Purpose

Render worker: keeps a WebSocket to the coordinator (`/ws/worker`), renders a frame on every `assign`, encrypts it with a key that is also the `payment_preimage` of an invoice on its own node, uploads the blob and reports `frame_ready` (SPEC §4.2, §4.3, §6.3). Rendering is behind the `Renderer` interface; the real one is the Blender runner (`src/blender.ts`), details in `docs/modules/worker-blender.md`.

## Public API

- `createWorker(options)` → `{ start(), stop(), whenIdle() }`. Options: `worker`, `token`, `coordinatorUrl` (HTTP base, the ws address is derived), `fnn` (`Fnn` of its own node), `renderer`, `price`, `WebSocket?` (constructor, global by default), `fetch?`, `log?`, `backoff?` (`{initial, max}`, 1000/30000 ms).
- `loadConfig(env?)` → `WorkerConfig`: the only place that reads the environment.
- `Renderer { render(req, signal): Promise<Uint8Array> }`, `fakeRenderer` (gradient of the needed size), `RenderRequest`.
- `src/main.ts`: `node src/main.ts`; runs only under `import.meta.main`, does nothing on import. Blender is wired in (`createBlenderRenderer`); `fakeRenderer` stays for tests.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `WORKER_ID` | `w1`, `w2` or `w3` |
| `WORKER_TOKEN` | this worker's token (one of the coordinator's `WORKER_TOKENS`) |
| `COORDINATOR_URL` | coordinator HTTP address (shared with web) |
| `FNN_<ID>_RPC` | RPC of its own node: `FNN_W1_RPC` for `w1` etc. |
| `PRICE_PER_FRAME_SHANNONS` | frame price if `assign` has none |
| `BLENDER_BIN` | path to Blender 4.5.17 (required; not an executable — startup error naming the variable) |
| `SCENES_DIR` | demo scenes directory, `/opt/framemesh/scenes` by default |

A missing variable or a bad value — `loadConfig` throws an error with the variable name, without the value.

## Frame steps

1. `assign` → render (`Renderer`) → PNG.
2. Fresh `preimage = randomBytes(32)` and `nonce = randomBytes(12)` per attempt (the node rejects a repeated `payment_hash`); `encryptFrame` with `aad = encodeAad(job_id, k, node_id)`.
3. `new_invoice({amount, currency: 'Fibt', payment_preimage, hash_algorithm: 'sha256', description: invoiceDescription(job_id, k)})`. No expiry is set: SPEC does not name one.
4. `PUT /api/frames/:job/:k` with `Authorization: Bearer`, body `ct‖tag`; a non-2xx response is an error.
5. Only after a successful PUT response: `frame_ready {job_id, k, nonce, aad, invoice}`.

Any error — one `frame_error`, text scrubbed of the key; an invoice step error has the fixed text `invoice failed: <error code or name>`, the node's text goes to neither `frame_error` nor the log. An `assign` that cannot be rendered safely (no node id; scene outside the contract; non-integer spp/seed; seed outside 0…2^31−1; resolution above `MAX_FRAME_PIXELS`; `price` not a positive integer) gets `frame_error` without rendering or upload. `cancel` for the current `job_id` aborts the frame: nothing is sent for it afterwards. A dropped connection also aborts the frame (the coordinator requeues it); reconnect — with a growing pause up to `max` and a new `hello`. A second `assign` while busy — `frame_error` for the new one, the current frame goes on. Price: the `price` field from `assign` if present, otherwise config.

The frame key does not get into logs, errors or `frame_error` (a test collects everything logged and looks for the key in both cases, with and without `0x`).

## Rogue (SPEC §5.4)

`rogue {mode}` is remembered until the next `rogue` and reset when the socket closes and in `stop()` (the coordinator resends the mode after `hello`); it is read once at the start of a frame (`runFrame`): a `rogue` in the middle of a render does not change that frame, it applies from the next; one function `produceFrame` (`src/rogue.ts`) makes the frame. `garbage` — a noise PNG; `upscale` — render at 1/3 resolution per axis (constant `UPSCALE_FACTOR`, 384×216 → 128×72) at 4 spp and a bicubic (Catmull-Rom) upscale; `wrong_key` — an honest PNG encrypted with a random key, while the invoice is made on a different preimage. Encryption is `sealFrame` (`rogue.ts`), tests use it too. The `rogue.test.ts` tests run `verifyFrame` on protocol vectors: `wrong_key` → `GCM_AUTH_FAIL`, `garbage` (a valid PNG of the needed size) → `SSIM_FAIL`, `upscale` → `TILE_FAIL`; a live cheat (a real 4 spp render) is in `blender.live.test.ts`, six cases, none PASS. Resetting the mode after the CB trips is done by the coordinator with the message `rogue {mode: null}`.

## What is stubbed in this task

Rendering in tests is `fakeRenderer` (in prod — Blender, see `worker-blender.md`); no WebSocket server is started, tests use a fake socket; the node is `FakeFnn`. A test against a real WS server comes with the coordinator task.

## Assumptions for the lead

- `frame_ready` carries `render_ms` (render) and `encrypt_ms` (encryption): whole ms from `performance.now()`, at least 1; `render_ms` runs from start to end of producing the frame (for an uploaded scene, with its download and job folder cleanup) (0 in metrics means "no measurement"; verify-e2e AC-17 requires `render_ms > 0`).
- The invoice is created before upload (order from the card): if upload fails, an unpaid invoice with a unique hash is left, which is harmless.
- An invoice started before `cancel`/disconnect stays on the node; there is nothing to cancel it with, and it does not go to the coordinator.
- The amount is a `number` (the type of `NewInvoiceReq.amount` is `Shannons`), not bigint.
- `PUT` goes without `?h=`: the contract defines the parameter only for `GET`.

Single render for the coordinator (ADR-0006): [worker-render-cli.md](worker-render-cli.md).

Blender 4.5.17 measurements (command, autoexec, time, long-lived process): `docs/modules/worker-blender-probe.md`.
