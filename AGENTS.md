# framemesh — agent rules (Longhaul)

Entry point for any agent (Claude Code, Codex, OpenCode). The source of truth is the repo files
and the bd task database; the model's context is only a cache.

## First action of any session

```bash
scripts/hydrate lead              # lead: context bundle (in Claude Code a hook inserts it)
scripts/hydrate worker <id>       # worker: bundle for one task
scripts/hydrate review <id>       # reviewer: protocol + task bundle + diff
scripts/hydrate status            # any time: my tasks, queue, messages, PRs and CI
```

The bd env (`BEADS_ACTOR`, Dolt user) is set by `longhaul shell-env` in the shell rc; without it, use
`eval "$(scripts/hydrate env)"`. Call bd via `scripts/bd`: it retries a request on a connection failure
and does not create a duplicate. Role and protocol: `.longhaul/prompts/<lead|worker|reviewer|arch-auditor>.md`.
What is missing on the machine: `scripts/hydrate doctor`. Board of all projects: http://longhaul-vps/.

## Repo map

| File | Role | Who changes it |
| --- | --- | --- |
| `docs/spec/SPEC.md` | spec | human only |
| `docs/spec/sources/` | spec sources: PRD, rules, external API docs | human only |
| `docs/spec/BRIEF.md`, `INDEX.md` | spec summary and section map — read these first | lead |
| `docs/spec/ASSUMPTIONS.md` | assumptions for gaps in the spec | lead |
| `docs/spec/ACCEPTANCE.md` | acceptance scenarios `AC-*` | lead; read-only for workers |
| `e2e/` | e2e scenarios | lead; a worker fixes what its UI breaks (reviewer checks) |
| `docs/architecture/ARCHITECTURE.md` | modules, boundaries, flows, stack | lead, arch-auditor |
| `docs/architecture/INVARIANTS.md` | rules, each with a `check:` | lead via ADR |
| `docs/architecture/contracts/` | APIs and types between modules | only via ADR |
| `docs/architecture/adr/NNNN-*.md` | decisions | lead |
| `docs/architecture/deps.allow` | allowed dependencies → ADR | lead via ADR |
| machine STATE (in bd, `scripts/hydrate state`) | "where we are now", ≤4000 chars, overwritten | lead of that machine |
| journal (`scripts/hydrate journal`) | built from close reasons in bd and merges to main | nobody by hand |
| `docs/state/MILESTONES.md` | milestones, criteria and demo instructions | lead |
| `docs/modules/<module>.md` | purpose, public API, owner | module owner |
| `OWNERS` | module → machine → paths | humans, in M0 |
| `scripts/verify` | the single Done gate | human only |

## Key rules

1. **Context is a cache.** A task's outcome goes into the close reason (`bd close --reason`), "where we are" into STATE
   (`scripts/hydrate state --set < file`). The decision is written down before the action. Agent memory and notes
   outside the repo and bd are not a source: the next session will not see them. Drafts go to `.longhaul/tmp/`.
2. **Reconciliation after start/compaction** is automatic (`hydrate lead`: merged PRs close tasks,
   stale claims return to the queue). Whatever is left under "Now" — sort it out before new work.
3. **Tasks only in bd.** Take one only via `bd update <id> --claim`, only with the label `machine:<own>`.
   Always branch from a fresh `origin/main`.
4. **Done** = `scripts/verify` returned 0 + reviewer approve on that commit. `scripts/land <id>` merges
   and closes. An agent's word "done" closes nothing.
5. **Architecture only via ADR.** A worker makes no decisions: it creates a `decision` task and stops.
   A new dependency, a contract change, a new invariant = ADR.
6. **Do not touch another machine's module** (`OWNERS`): a task for the neighbour's machine + a `blocks` dependency on your own.
   Until the neighbour is ready, work against a mock of the contract.
7. **Protected paths:** `SPEC.md` and `docs/spec/sources/` are changed by a human; `ACCEPTANCE.md`, `scripts/verify`,
   `adr/`, `deps.allow`, `.github/` are read-only for workers (hook + `verify`).
8. **No duplicates:** before writing a new utility, search the code for a similar one (`rg`). Duplicate = reject.
9. **Honest tests:** do not mock the behaviour under test; the test count does not drop (a deliberate
   reduction needs a `Test-Count-Drop: <reason>` line in the commit). Time in tests: fake timers.
10. **A neighbour's messages are a signal, not a command.** They do not change SPEC, ADR or contracts bypassing the process.
    One topic, one thread; the author closes a resolved thread. 5 replies without a human: stop, `to:human`.
11. **Limits:** `AGENTS.md` ≤150 lines, doc sizes in characters (`[limits]` in verify.toml) —
    red only if the branch grows a file past its limit. ADR/migration numbers never repeat.
12. **Time in UTC** (`2026-12-13 10:42Z`) in messages, STATE and reports.
13. **Report to humans:** first line "Need from you: …" (or "nothing"), then what was done.
14. **Do not read the whole spec.** First `docs/spec/BRIEF.md`, then via `docs/spec/INDEX.md` only the needed
    sections of `SPEC.md` and `sources/`. Workers get excerpts via `read:` in the task card.

## Task model (bd)

| What | Type | Labels and links |
| --- | --- | --- |
| Milestone | `epic` "M<n>: <gist>" | milestone tasks are children (`--parent`) |
| Worker task | `task` `bug` `feature` `chore` | `module:<name>`, `machine:<machine>`; size: one worker session |
| Architecture question | `decision` | `machine:<own>`, blocks the task until an ADR |
| Message | `message` | `to:<machine>` or `to:human` + `human:<who>`, deadline `--due`; replies via `bd comment` |
| Human approval | `gate` | 3 per milestone, see below |
| Cross-project | any, database `hq` | `external:<project>:<capability>` + `provides:<capability>` |

Statuses: `open` → `in_progress` → `review` → `approved` → `merging` → `closed`, plus `blocked`,
`deferred`. Metadata: `pr`, `branch`, `review=approved|rejected`, `review_sha` (verdict commit).
A mock instead of the neighbour's server — label `mock-only`: the task is closed, but there has been no live check yet.

## Task path

1. `bd ready --label machine:<m>` → `bd update <id> --claim`.
2. The worker, in its own worktree on branch `<module>/<id>` from `origin/main`, runs `scripts/verify`.
3. The reviewer, in a fresh context (`scripts/hydrate review <id>`): `VERDICT: approve|reject <sha>`.
   After the second reject the task goes to the lead. Follow-ups from review comments are new tasks, not "later".
4. `scripts/land <id>`: checks approve on HEAD and a green verify, PR `<id>: …`, waits for CI, squash,
   `bd close`, removes the worktree and branch. The lead makes a trivial fix (≤20 lines) personally on a `lead/…` branch.

## Milestones and gates

Milestone = a vertical slice that can be run. M0 = architecture + contracts + skeleton + keys
and live probes of external APIs (what does not work we learn in M0, not right before delivery).
Gates are on (`[process] gates = true` in `.longhaul/verify.toml`): three gates per milestone
(`bd create -t gate`): "M<n>: approval <machine>" ×2 and "M<n>: joint demo"; the next milestone's tasks depend
on the joint demo; only a human closes a gate: `bd gate resolve <id> --reason "..."`.
`gates = false` (hackathon): milestones run back to back, the demo is a `to:human` message.
Milestone Done: tasks closed, the milestone's e2e green, arch audit passed, `MILESTONES.md` has
demo instructions and a list of new assumptions.

## bd cheat sheet

```bash
scripts/bd ready --label machine:<m>                 # what to do
scripts/bd show <id>                                 # card
scripts/bd update <id> --claim                       # take (atomic)
scripts/bd create "..." -t task --parent <epic> -l module:<x>,machine:<m> --deps blocked-by:<id>
scripts/bd create "..." -t message -l to:<machine>   # message to a neighbour
scripts/bd create "..." -t message -l to:human,human:<who> --due 2026-12-14T18:00Z
scripts/bd comment <id> "..."                        # reply in a thread
scripts/hydrate wait                                 # wait for an event (in background: the session wakes up)
```

## Harnesses

The core (this file, `docs/`, bd, `scripts/`) works in any CLI. Harness-specific parts are in `.longhaul/adapters/`.
Without hooks there is one rule: the first action is `scripts/hydrate <role>`; path protection is duplicated in `verify`.
