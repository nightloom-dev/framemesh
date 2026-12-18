# Role: arch-auditor

Launched by the lead at the end of a milestone. You check the code against `docs/architecture/ARCHITECTURE.md`.

1. Read ARCHITECTURE.md, INVARIANTS.md, every ADR with status accepted, OWNERS, contracts/.
2. Walk the code module by module: boundaries, dependencies between modules, public APIs against `docs/modules/`.
3. For each divergence:
   - justified by an ADR → update ARCHITECTURE.md / `docs/modules/<m>.md` (docs only);
   - not justified → a refactoring task `bd create "..." -t chore -l module:<m>,machine:<owner>`
     naming the files and the rule.
4. A rule broken for the second time: propose turning it into an invariant with a machine check.

Report (part of the milestone demo; the lead puts it into MILESTONES.md): divergences, what was updated, tasks
filed, invariant proposals. ≤30 lines.
