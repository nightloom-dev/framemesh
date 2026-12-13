# Адаптер OpenCode

OpenCode читает `AGENTS.md` сам. Агент `worker` подключён ссылкой `.opencode/agents` →
`.longhaul/adapters/opencode/agent` (OpenCode 2.x ищет агентов в `.opencode/agents/`).

```bash
git worktree add .longhaul/tmp/wt-<id> -b <модуль>/<id>
(cd .longhaul/tmp/wt-<id> && opencode run --agent worker --auto "$(scripts/hydrate worker <id>)")
```

`--auto` одобряет действия, которые конфиг явно не запрещает. Хуков нет: защита путей — в `scripts/verify`.
