# ADR-0006: Coordinator renders reference renders via the worker module's command-line entry

- Status: accepted
- Date: 2026-12-14
- Machine/author: unwinned (modules coordinator, worker)
- Task: framemesh-920.30 (binding reference renders to Blender), thread framemesh-wisp-8t9

## Context

SPEC §3 and §4.1: the coordinator renders the reference render and tile with the same Blender and in the same sandbox as workers. The
Blender runner (command line, process group, stop on timeout, environment whitelist, stripping PNG
metadata) lives in `apps/worker` (framemesh-920.22). The `no-cross-module` rule forbids
`apps/coordinator` from importing `apps/worker`, and copying the runner is not allowed (AGENTS.md, rule 8).

## Options

1. A shared package `packages/blender`: needs changes to the root `.dependency-cruiser.cjs` and `OWNERS` (files of
   another machine and of humans).
2. A command-line builder function in `@framemesh/protocol`: a contract change, and process control still
   lives in two places.
3. The runner stays in `apps/worker`; the module gets a command-line entry for a single render, and the coordinator
   runs it as a child process. No cross-module import; rules and `OWNERS` do not change.

## Decision

Option 3.

- `apps/worker` gets the entry `node apps/worker/src/render-cli.ts`: one render request as JSON on stdin (scene,
  frame, seed, samples, size, denoise, optional border), PNG on stdout, exit code 0. On error: non-zero code and
  a short fixed text on stderr. The entry calls the same runner as the worker; it has no tokens, keys or network,
  and reads the scene only from a local directory.
- `apps/coordinator` implements `SceneRenderer` on top of this entry: one render at a time, its own timeout; stop on
  timeout and cancel = SIGTERM to the entry and waiting for its exit (the entry itself kills the Blender process group; killing the
  entry's group does not reach Blender; SIGKILL to the entry is a last resort: Blender is left unbounded; clarified on 14.12 per
  review framemesh-920.35), a response size limit, response check via the contract's `decodePng`. Paths to the entry, Blender and
  scenes come from process configuration, not from the client.
- The coordinator image contains the `apps/worker` sources and Blender (framemesh-920.25).

## Consequences

- Invariants: none new; `no-cross-module` does not change (no imports between apps).
- Dependencies (`deps.allow`): none new.
- Affected modules and contracts: `apps/worker` (new entry), `apps/coordinator` (adapter); the
  `@framemesh/protocol` contract does not change.
- Cost: an extra Node start per reference render. If framemesh-f9q.8 measurements show a noticeable gain from
  a long-lived process, the entry gets a "several requests per launch" mode without changing this decision.
- Option 1 or 2 can be adopted later in a separate ADR: the coordinator adapter is the only place to swap.
