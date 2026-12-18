# ADR-0001: Decisions are recorded in ADRs

- Status: accepted
- Date: 2026-12-13
- Machine/author: Longhaul template

## Context

Agents forget decisions after compaction and make contradictory ones. State must live in files.

## Decision

Every architectural decision is a file `adr/NNNN-slug.md` following the `0000-template.md` template.
A worker makes no decisions: it creates a `decision` task, and the lead writes the ADR (skill `write-adr`).
A rule becomes an invariant only if it has a machine check (`check:`).

## Consequences

- `hydrate` shows the lead the titles of all ADRs, and a worker the ADRs mentioned in its task.
- A new dependency or a contract change requires an ADR.
