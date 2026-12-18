---
name: take-task
description: Take a ready task of your machine via the atomic --claim, hand it to a worker in a separate worktree, run the review and land it in main via scripts/land. The lead's main work loop.
---

# take-task

## 0. Capacity

`scripts/hydrate status`: my tasks in progress and the queue, sorted by priority and by the number of
tasks they unblock. Workers + reviewers at once ≤ `max_workers` (`scripts/hydrate profile`).

## 1. Take

```bash
scripts/bd update <id> --claim     # fails if the task is already taken — take the next one
```
`decision` tasks of your machine are for you, not a worker: the `write-adr` skill. Several small tasks
of one module (≤50 lines each) go to one worker as a batch, one commit per task.

## 2. Worker

Claude Code: the `worker` subagent (own worktree from `origin/main`), `model` = `models.worker`, in the background:
> "Task <id>. First `scripts/hydrate worker <id>`, branch `<module>/<id>`."

`scripts/bd update <id> --set-metadata branch=<module>/<id>`: `land` finds the branch by it.

External CLI (optional, another model):
```bash
git fetch -q origin && git worktree add .longhaul/tmp/wt-<id> -b <module>/<id> origin/main
codex exec -C .longhaul/tmp/wt-<id> -s workspace-write -c sandbox_workspace_write.network_access=true \
  "$(cd .longhaul/tmp/wt-<id> && scripts/hydrate worker <id>)" < /dev/null
git -C .longhaul/tmp/wt-<id> add -A && git -C .longhaul/tmp/wt-<id> commit -m "<id>: ..."   # commit on Codex's behalf
```

## 3. Worker report

- Created a `decision` → the task waits for an ADR (`write-adr`), then a new worker on the same branch.
- `verify` red → a new worker on the same branch with the verify output.
- Green → the `review` skill.

## 4. Land

```bash
scripts/land <id>      # approve on HEAD + a green verify trace → PR, CI, squash, bd close, cleanup
```
`land` refuses with a reason (review not on this commit, no verify run, CI red, conflict):
fix the reason, do not work around it. Landings go one at a time (a lock); parallel `land` calls wait.

## 5. After

- The task outcome goes into the close `--reason` (land writes it from the title; anything important learned goes into `scripts/bd
  comment <id>` before land).
- STATE (`scripts/hydrate state --set`) only when "where we are" changes: milestone, next step, blockers.
- Unblocked a neighbour's task: do nothing, the wake-channel wakes them.
- Every few tasks: `scripts/hydrate gc` (merged worktrees and branches).
