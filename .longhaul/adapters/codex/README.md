# Codex CLI adapter

Codex reads `AGENTS.md` by itself — no separate config is needed. Its role in Longhaul: an external worker or
a reviewer on another model that the lead calls through the shell.

```bash
# worker: own worktree and branch <module>/<id>
git worktree add .longhaul/tmp/wt-<id> -b <module>/<id>
codex exec -C .longhaul/tmp/wt-<id> -s workspace-write -c sandbox_workspace_write.network_access=true \
  "$(scripts/hydrate worker <id>)" < /dev/null
git -C .longhaul/tmp/wt-<id> add -A && git -C .longhaul/tmp/wt-<id> commit -m "<id>: ..."   # commit on Codex's behalf

# reviewer on another model
(cd .longhaul/tmp/wt-<id> && codex exec --sandbox read-only "$(scripts/hydrate review <id>)" < /dev/null)
```

The `workspace-write` sandbox writes only to the worktree and sees `.git` as read-only, so the lead commits
after the worker's report (running `scripts/verify` in the worktree first). Network access is for `bd`.
`< /dev/null` is required: without a TTY `codex exec` waits for more input on stdin and hangs.
There are no hooks, so: the first action of a session is `eval "$(scripts/hydrate env)" && scripts/hydrate <role>`
(stated in AGENTS.md), and path protection relies on `scripts/verify` (protected-paths).
