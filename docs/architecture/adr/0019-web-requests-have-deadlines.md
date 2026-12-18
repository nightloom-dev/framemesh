# ADR-0019: Every web network request has a deadline and can be cancelled

- Status: accepted
- Date: 2026-12-15
- Machine/author: naezo (web module)
- Tasks: framemesh-ykp.34, framemesh-ykp.36, framemesh-ykp.39; final M3 architecture audit

## Context

A request without a deadline leaves the UI waiting forever: a frame stays "being checked" with no error, a button stays busy, the
metrics table on `/guide` never appears. The rule "a request has a deadline" was fixed three times, each time finding new calls:
frame blob and refs (framemesh-ykp.34), Replay index, manifest and events, anchor polling (framemesh-ykp.36),
POST requests and `metrics.jsonl` (framemesh-ykp.39). The final M3 architecture audit proposed a machine check.

## Decision

1. In `apps/web/src`, `fetch` is called only in `api.ts`, `source/*.ts`, `guide/guide.ts` and in the
   `realFetch` wrapper in `session.tsx`.
2. Every such call gets a `signal` from `withTimeout` (`source/types.ts`), the only deadline wrapper: at the
   deadline the request is rejected with "request timed out" and aborted; unsubscribing the source aborts it earlier.
3. Deadlines are named constants: `INFO_TIMEOUT_MS` 8 s (network, JobInfo, Replay index and manifest, anchor
   polling), `SOURCE_TIMEOUT_MS` 30 s (blob, refs, Replay events, `metrics.jsonl`, POST with JSON),
   `UPLOAD_TIMEOUT_MS` 5 min (`.blend` upload: coordinator itself drops a slow one after 60 s; the deadline covers
   the case where it does not respond at all), `ANCHOR_TIMEOUT_MS` 5 min (POST anchor waits in the coordinator queue for
   the previous anchor's commit; the wait limit there is `L1_POLL_LIMIT_MS`, the same 5 min).
4. A POST is not retried after its deadline: the server may have executed it. A GET is retried only where that is specified
   (JobInfo, once).
5. New invariant INV-14; check: `apps/web/src/requests.arch.test.ts` (by file text: call site and
   presence of `signal`).

## Rejected

- The rule only in the module note: that was the case, and it was broken three times.
- A dependency-cruiser rule: it sees imports, and `fetch` is a global function.
- ESLint `no-restricted-globals` with per-file exceptions: it would restrict the call site but not check for `signal`;
  we do not keep two checks for one rule.
- A "no progress" deadline instead of one from request start: more accurate for large files, but a recording blob is ~155 KB;
  revisit if frames grow.

## Consequences

A new web request goes through `withTimeout`; a new file with `fetch` means editing the list in the arch test with a link to
this ADR. The check is textual; its limits:

- it cannot prove that `signal` came from `withTimeout`; the word `signal` in a comment inside the arguments
  counts as a real one;
- the call site is checked by the `fetch` token: it does not see a `FetchFn` function under another name;
- `XMLHttpRequest`, `sendBeacon` and `EventSource` are outside the rule (web has none);
- the word `fetch` in a comment or string of a non-allowed file, and reformatting the two calls with `init`
  (`api.ts`, `session.tsx`), turn the check red: it fails on the safe side.

The rest stays with review and behavioural tests (`source/requests.test.ts`, `api.test.ts`).
