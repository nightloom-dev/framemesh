# Адаптер Codex CLI

Codex читает `AGENTS.md` сам — отдельного конфига не нужно. Роль в Longhaul: внешний воркер или
ревьюер другой модели, которого лид вызывает через shell.

```bash
# воркер: своя worktree и ветка <модуль>/<id>
git worktree add .longhaul/tmp/wt-<id> -b <модуль>/<id>
codex exec -C .longhaul/tmp/wt-<id> -s workspace-write -c sandbox_workspace_write.network_access=true \
  "$(scripts/hydrate worker <id>)" < /dev/null
git -C .longhaul/tmp/wt-<id> add -A && git -C .longhaul/tmp/wt-<id> commit -m "<id>: ..."   # коммит за Codex

# ревьюер другой модели
(cd .longhaul/tmp/wt-<id> && codex exec --sandbox read-only "$(scripts/hydrate review <id>)" < /dev/null)
```

Песочница `workspace-write` пишет только в worktree, `.git` для неё только на чтение — коммит делает лид
после отчёта воркера (сначала `scripts/verify` в worktree). Сеть — для `bd`.
`< /dev/null` обязателен: без TTY `codex exec` ждёт дополнительный ввод из stdin и висит.
Хуков нет, поэтому: первое действие сессии — `eval "$(scripts/hydrate env)" && scripts/hydrate <роль>`
(записано в AGENTS.md), защита путей держится на `scripts/verify` (protected-paths).
