---
name: plan-milestone
description: Slice the spec into milestones (vertical slices) and the current milestone into tasks in bd with labels, dependencies and three gates. Use in phase 0, after a milestone is approved, and when replanning.
---

# plan-milestone

Input: `docs/spec/BRIEF.md` and `INDEX.md` (from `SPEC.md` only the sections INDEX points to), `ACCEPTANCE.md`,
`ASSUMPTIONS.md`, `ARCHITECTURE.md`, `OWNERS`, `MILESTONES.md`.
If BRIEF and INDEX are still templates, first write them from `SPEC.md` and `docs/spec/sources/` (BRIEF is a summary
of ≤10,000 characters, INDEX is "SPEC section → topic → which module reads it"), then slice.
Profile: `scripts/hydrate profile` → `machine`. You slice **only your own modules** (OWNERS).

## 1. Milestones (once per project; update when the spec changes)

Milestone = a vertical slice that can be run and shown in 5 minutes. M0 is always
"Architecture and skeleton" plus keys and live probes of every external API (responses saved as fixtures): what does not
work we learn in M0. Each following milestone closes a set of `AC-*` scenarios.
In `MILESTONES.md`, a section per milestone:
`## M<n>: <gist> — status: planned` + goal, AC scenarios, demo criteria, "How to run the demo: —".
In bd, an epic per milestone so the whole plan is visible on the board (shared by both machines: first
`bd list -t epic`; no `machine:` label, otherwise the epic lands in the board's "Ready" column):
`bd create "M<n>: <gist>" -t epic -d "<goal; AC-…; demo criterion>" --silent`.
The milestone deadline, if there is one, goes into `--due` (`+2d`, `2026-12-14`; for an existing epic `bd update <id> --due …`),
not as text in the description: the board uses it to count what is left and whether the milestone is behind.

## 2. Epic and gates of the current milestone

Gates only if `[process] gates = true` in `.longhaul/verify.toml` (the default). With `false`,
create only the epic: milestones run back to back, the demo is a `to:human` message.
If the epic does not exist yet (shared by both machines — check `bd list -t epic`):
```bash
E=$(bd create "M<n>: <gist>" -t epic --silent)
G1=$(bd create "M<n>: approval naezo" -t gate -l machine:naezo --silent)
G2=$(bd create "M<n>: approval unwinned" -t gate -l machine:unwinned --silent)
GD=$(bd create "M<n>: joint demo" -t gate --silent)
bd dep add $GD $G1 && bd dep add $GD $G2
```
An approval gate only for machines that own a module in `OWNERS` (one machine, one approval gate).
Tasks of the next milestone (once created) depend on the previous `GD`: `bd dep add <task> <GD>`.
Write the epic and gate ids into the milestone's section in `MILESTONES.md`.

## 3. Tasks for your own modules

Slicing rules:
- Size: one worker session: one module, ≤ ~400 diff lines, a verifiable result.
- Each task has `module:<name>`, `machine:<own>`, done criteria (`--acceptance`), links to
  ADRs/contracts/AC in the description and an `ac:<AC-n>` label per scenario. A task without a link to its source
  is not created. A line `read: <file>#<section>, <file>:<from>-<to>` in the description makes `hydrate worker`
  insert exactly those excerpts for the worker, so it does not read whole docs. Spec sections come from `INDEX.md`:
  `read: docs/spec/SPEC.md#<section>` for each section the task needs.
- A task against a neighbour's server that does not exist yet → a contract mock + the `mock-only` label on your task.
- Order through dependencies, not numbers: `--deps blocked-by:<id>`.
- Contracts and mocks first, then the implementation against the mock.
```bash
bd create "<what to do>" -t task --parent $E -l module:<m>,machine:<own> \
  -d "<context, ADR-NNNN, contract, AC-n>" --acceptance "<verifiable criteria>" \
  --deps blocked-by:<id> --silent
```
- Work needed in a neighbour's module → a task with `machine:<neighbour>` + `--deps blocks:<own task>`,
  and a message to the neighbour `bd create "..." -t message -l to:<neighbour>`.
- An architecture question without an ADR → first a `decision` and the `write-adr` skill.

## 4. Milestone e2e

For each `AC-*` of the milestone the lead writes an e2e spec in `e2e/` (read-only for workers) and merges it with
`test.fixme`, otherwise `verify` is red until the implementation lands. Do not create a worker task to "remove the fixme": `e2e/` is
closed to workers. The lead removes `test.fixme` personally in the milestone-closing PR (`lead/<machine>-close-m<n>`); green e2e
is the milestone criterion.

## 5. Record

`MILESTONES.md` (milestone status `active`, epic and gate ids) via a PR on branch `lead/<machine>-plan-m<n>`.
STATE (`scripts/hydrate state --set`): the next step. `scripts/hydrate coverage`: every `AC-*` has a task.
