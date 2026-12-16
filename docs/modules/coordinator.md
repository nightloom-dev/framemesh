# coordinator — core (framemesh-920.17)

`apps/coordinator` (`@framemesh/coordinator`): pure logic, no network or timers. Exports:
`createCoordinator(ports, opts)` and the port types. HTTP/WS, the payment agent, references, CB, Replay and L1 wrap the core.

The network shell (HTTP, sockets, blob, entry point) is in [coordinator-http.md](coordinator-http.md).

## Core API

`submit(spec)`, `info(id)`, `pause/resume/cancel(id)` → `{ok, value}` or `{ok:false, error: not_found|bad_state}`,
`workerConnected/Disconnected(w)`, `onWorkerMessage(w, msg)` (`frame_ready`, `frame_error`; the shell checks
`hello`), `subscribe(id, fn)` (full history, then live events in order; returns an unsubscribe),
`history(id)`, `publish(id, event)` (events not from the core, e.g. `balances`), `attempt(id, payment_hash)` and
`latestAttempt(id, k)` → `{payment_hash, k, worker, paid, verdict?}` (for HTTP: refs only after payment, blob
of a given attempt). `submit` throws if `frames` is not an integer or is < 1.

## Ports (implemented by the following tasks)

| Port | What | Who |
| --- | --- | --- |
| `clock.now()` | event `ts` | shell |
| `workers.send(w, msg)` | `assign`, `cancel` | WS `/ws/worker` (920.19) |
| `payments.check(draft)` | SPEC §4.4 item 1: parse and check the invoice, returns `payment_hash`; `ok:false` = `INVOICE_FAIL` | artist-agent (920.20), see [coordinator-payments.md](coordinator-payments.md) |
| `payments.pay(attempt)` | ONE `send_payment` attempt + polling, no retry; `ok:false` = route failure. The core decides the (single) retry | artist-agent |
| `payments.verify(attempt, preimage)` | `verifyFrame`; if it throws = reference bug, frame requeued without a ban; `HASH_MISMATCH` is also our bug | artist-agent + references (920.21) |
| `references.prepare(job, k)` | the core waits for it before `assign`; reject = frame requeued, not sent. Must be idempotent per (job, k): calls may overlap (disconnect during preparation and re-issue) and repeat (after Pause) — this is the references task's job | 920.21 |
| `log` | background task failures | shell |

## States

Job: `queued → running ⇄ paused`; from `running|paused` — `done` (all frames PASS), `failed` (all 3 workers banned or excluded),
`cancelled`; from `queued` — `cancelled`. One live job (running or paused holds the lock); FIFO queue,
`position` from 1, `eta_s = ceil(frames ahead * est_frame_s / connected workers)`; `job_state queued` is sent
when the position changes.

Frame: `pending → assigned → encrypted → paid → verified`. Attempt = `{payment_hash, nonce, aad, invoice, ...}`,
created on `frame_ready` after `check`; the frame keeps all attempts. Non-PASS or failure → `pending`.

Events: `job_state running` (or `queued`), per frame `frame_assigned, frame_encrypted, frame_paid, frame_verified`,
at the end `job_state done`, then `job_done`. FAIL: `circuit_breaker` follows `frame_verified`
(`loss = price + fee`; `INVOICE_FAIL` — 0, no `frame_verified`).

## Decisions where the spec is silent (for the lead)

- A worker holds one frame from issue to verdict (§4.6 item 2 in the strict form); no other limits. The slot is taken at once,
  `frame_assigned` goes out at once (AC-23: first frame ≤ 5 s after start), `assign` to the worker — after `references.prepare`.
- `frame_assigned` means "the frame is pinned to a worker"; the worker gets it when the reference is ready. A frame may return
  to the queue without ever reaching the worker: pause during preparation (slot freed silently, re-issue on `resume`, not counted
  as a re-issue or a fault), worker disconnect (first time — normal re-issue, after that a fault), preparation failure
  (`prepare_failed`, counts toward `MAX_REQUEUES`). Then a new `frame_assigned` follows for the same frame, possibly to
  another worker, with no "withdrawn" event, as with any re-issue (no `frame_error` event); if this
  failure used up `MAX_REQUEUES`, `job_state failed` comes instead. Cancel or job failure: announced frames stay
  without follow-up, only the final `job_state` comes next. The time from `frame_assigned`
  to `frame_encrypted` includes reference preparation; the coordinator has no deadlines or metrics from this event. Studio adds an attempt on every `frame_assigned`, so a withdrawn re-issue looks like an extra empty attempt.
- Pause: no new issues and no new payments; a payment and a check in flight run to the verdict; a frame whose
  `frame_ready` arrived while paused, and a payment retry, wait for `resume`. An attempt is paid at most once.
- Cancel: `cancel` to every worker with a sent frame of this job, the lock is released at once, but a worker with a
  frame in payment or verification stays busy until the verdict (money was sent; PASS stays). No payment starts for a cancelled job.
- Payment: one failure — one retry (waits for `resume` if paused), the second — frame requeued without a ban, all in the log
  (job, frame, hash, no preimage).
- Worker disconnect with a frame before `frame_ready`/invoice check: frame requeued, no ban; a frame in payment/verification
  stays with the worker until the verdict. A stale `check` reply after the worker left is dropped. `frame_error`: frame
  goes back to the queue, no ban; counts as a worker fault (below). `frame_ready`/`frame_error` before `assign` is sent are ignored.
- Re-issues not caused by the worker (route failure, preparation failure, `HASH_MISMATCH`, verify threw)
  are counted per frame (bans are not); `MAX_REQUEUES = 3` (lead's assumption) — on the third the job is `failed`, reason in the log, `cancel` goes to the workers of the job's frames, the lock is released; a worker in payment is freed when the payment ends (on failure — without retry).
- Worker fault (`frame_error`, including from the shell for `frame_ready` without a blob; disconnect while holding a frame)
  is counted per worker in the job (`faults`), not toward the frame limit. `MAX_WORKER_FAULTS = 3`: the third fault — the worker
  is excluded from the job until its end (`excluded`; not a ban, no `circuit_breaker`, one log line; works
  again in the next job). After a fault the frame does not return to the same worker while another connected, unbanned, unexcluded
  worker is free right now (otherwise it does: the fault counter sets the limit). All banned or excluded → `failed`; a job where everyone fails
  ends after 3 × 3 = 9 issues.
- Worker disconnect before `assign` (references are being prepared) — a normal re-issue the first time for a frame/worker pair and
  a fault from the second time (otherwise a flapping worker re-renders references forever). `pump` repeats while
  a pass issues anything (a worker that skipped a frame for a free neighbour looks again once that neighbour is busy).
- Loss in `circuit_breaker` = price + fee actually paid; a worker with a "paid, not verified" frame gets
  no new one until the verdict (the slot is busy until then).
- Known limit: a worker that does not settle the payment (hold invoice) holds the slot and frame until the payment expires on the network;
  the job waits, no money is lost; the slot stays busy for later jobs too. A ban for idling would need a new CB reason in the contract; not done.
- `HASH_MISMATCH` (A-1) is not a CB reason: `frame_verified` with this verdict, a log line, frame requeued, no ban and
  no `circuit_breaker`.
- CB: FAIL/`INVOICE_FAIL` — ban until the job ends, frame requeued (`references.prepare` gives a new tile), all 3
  banned → `failed`.
- `seed_k = seed + k`; `spp`, `res`, `seed`, `job_id` are set by the caller. `job_state running` without `position`/`eta_s`;
  a finished job stays in memory (history for Replay).

References and tiles (`references`): [coordinator-refs.md](coordinator-refs.md).

L1 (ccc: Type ID, anchor, queue, statuses, pitfalls; probe 14.12): [coordinator-l1.md](coordinator-l1.md), Stake Cell: [coordinator-l1-stake.md](coordinator-l1-stake.md). Implementation (anchor, queue, `register-workers`, setup, live run): [coordinator-l1-impl.md](coordinator-l1-impl.md).
