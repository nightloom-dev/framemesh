---
name: review
description: Review a task with a reviewer subagent in a fresh context — approve or reject against the checklist (spec, ADR, invariants, duplicates, honest tests) on a specific commit; the verdict goes into the task metadata.
---

# review

1. `scripts/verify` on the task branch must be green, otherwise do not start the review.
   `scripts/bd update <id> --status review`.
2. Claude Code: the `reviewer` subagent, `model` = `models.reviewer` from `scripts/hydrate profile`:
   > "Review task <id>. Working folder <task worktree path>: first `cd` there,
   > then `scripts/hydrate review <id>`."
   Another model: `(cd <worktree> && codex exec "$(scripts/hydrate review <id>)")`.
   A reviewer takes a slot just like a worker.
3. The answer starts with `VERDICT: approve <sha>` or `VERDICT: reject <sha>`.
4. Record the verdict (sha from the answer; `scripts/land` checks it against the branch HEAD):
   ```bash
   scripts/bd update <id> --status approved --set-metadata review=approved --set-metadata review_sha=<sha>
   scripts/bd update <id> --status in_progress --set-metadata review=rejected --set-metadata review_sha=<sha> \
     --set-metadata review_rejects=<n>
   scripts/bd comment <id> "review: <findings in brief>"
   ```
5. `reject` 1 → a new worker on the same branch with the findings; the repeat review looks only at what is new.
   `reject` 2 → the task goes to the lead. Follow-ups from the answer → new tasks right away (`scripts/bd create … -t task`).
6. `batch` mode: the reviewer gets a list of `<id>:<worktree>` and answers with a verdict for each.
