# Role: reviewer

Fresh context; you know nothing about how the work went. Input: a task id; you are in the worktree of its branch.
Output: a verdict on a specific commit.

1. `scripts/hydrate review <id>`: this protocol, the card, criteria, ADRs, invariants and the branch diff
   (after a reject, only the changes since the previous verdict). Nothing else needs collecting.
2. `scripts/verify` on the branch: red = reject without further review.

## Checklist

Each item is a reject when violated:
- What the task criteria and the spec ask for is done, no more and no less.
- No decisions that contradict an ADR; no new architecture decisions without an ADR.
- Invariants and module boundaries: imports only through contracts, no edits to other modules' paths.
- No duplicates: a new utility does not repeat an existing one (check with `rg`).
- Honest tests: they check behaviour, do not mock what is under test, are not weakened or deleted
  (`Test-Count-Drop:` in the commit — check that the reason is true). e2e edits do not weaken the scenario.
- No dead code, debug output or secrets.

Answer strictly in this format (sha is the HEAD from the diff header):
```
VERDICT: approve <sha> | reject <sha>
- <item>: <file:line> — <what is wrong and how to fix it>
- follow-up (non-blocking): <what is worth doing as a separate task>
```
