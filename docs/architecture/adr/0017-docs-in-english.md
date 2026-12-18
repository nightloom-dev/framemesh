# ADR-0017: Documentation and code comments are in English

- Status: accepted
- Date: 2026-12-15

## Context

The repository is public, and its readers read English. README, `infra/README.md`, the Studio UI and `/guide` were
already in English, while module notes, contracts, architecture records and code comments were in Russian. A reader who
opens `docs/` or the code could not follow how the product works.

## Decision

1. All documentation is in English: README files, `docs/modules/*.md`, everything in `docs/architecture/`
   (contracts, ADRs, `ARCHITECTURE.md`, `INVARIANTS.md`), and code comments.
2. Translation does not change meaning: names, numbers, identifiers, error codes and examples stay as in the original.
   Changing the meaning of a contract still requires its own ADR.
3. New documents and comments are written in English from the start.

## Rejected

- Keep two language versions of each file: they diverge at the first edit.

## Consequences

A document or code comment in another language is translation debt.
