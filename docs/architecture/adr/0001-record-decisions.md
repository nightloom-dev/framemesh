# ADR-0001: Decisions are recorded in ADRs

- Status: accepted
- Date: 2026-12-13

## Context

Architectural decisions made in discussion or in code review get lost, and later changes contradict them. A decision
has to live in the repository next to the code it governs.

## Decision

Every architectural decision is a file `adr/NNNN-slug.md` following the `0000-template.md` template; numbers are not
reused. A rule becomes an invariant in `INVARIANTS.md` only together with the way it is enforced (`check:`).

## Consequences

- A new dependency, a contract change or a new invariant requires an ADR.
- A superseded decision keeps its file; the newer ADR names what it replaces.
