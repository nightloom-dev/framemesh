# OpenCode adapter

OpenCode reads `AGENTS.md` by itself. The `worker` agent is linked via `.opencode/agents` →
`.longhaul/adapters/opencode/agent` (OpenCode 2.x looks for agents in `.opencode/agents/`).

```bash
git worktree add .longhaul/tmp/wt-<id> -b <module>/<id>
(cd .longhaul/tmp/wt-<id> && opencode run --agent worker --auto "$(scripts/hydrate worker <id>)")
```

`--auto` approves any action the config does not explicitly forbid. There are no hooks: path protection is in `scripts/verify`.
