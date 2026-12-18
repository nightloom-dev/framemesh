# ADR-0017: Documents the judges read are in English

- Status: accepted; item 2 superseded 2026-12-18 by the owner (naezo): all docs are in English except `docs/spec/SPEC.md` and `docs/spec/sources/` (human-only files)
- Date: 2026-12-15
- Machine/author: naezo (monorepo root); agreed with unwinned (thread framemesh-wisp-6lu)
- Tasks: framemesh-ykp (submission 18.12)

## Context

The repository is public, and the hackathon judges read English. README, `infra/README.md`, the Studio UI and
`/guide` are already in English, while module notes and inter-module contracts are in Russian (as the process template sets).
A judge who opens `docs/` cannot read what explains how the product works.

## Decision

1. In English: `docs/modules/*.md` and `docs/architecture/contracts/*.md`.
2. Process material stays in Russian: ADRs, `INVARIANTS.md`, `ARCHITECTURE.md`, `ASSUMPTIONS.md`, `ACCEPTANCE.md`,
   `MILESTONES.md`, `BRIEF.md`, `AGENTS.md`, tasks and messages in bd, code comments.
3. Translation does not change meaning: names, numbers, identifiers, error codes and examples stay as in the original. Changing
   the meaning of a contract still requires its own ADR and the other lead's consent.
4. The file owner translates (`OWNERS`): naezo — `contracts/protocol.md`, `docs/modules/{web,protocol,addon,scenes}.md`;
   unwinned — `contracts/fnn-rpc.md` and the notes of its modules. New module notes and contracts are written
   in English from the start.

## Rejected

- Translate everything, ADRs and process included: a lot of text with no value for judging; the process is read by leads and team members.
- Keep two versions of each file: they diverge at the first edit.

## Consequences

A module note or contract in Russian after 17.12 is translation debt. File size after translation stays within
the `verify` limits.
