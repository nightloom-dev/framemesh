---
name: review
description: Ревью задачи сабагентом-ревьюером в свежем контексте — approve или reject по чек-листу (ТЗ, ADR, инварианты, дубли, честность тестов) на конкретный коммит; вердикт в метаданных задачи.
---

# review

1. `scripts/verify` на ветке задачи должен быть зелёным, иначе ревью не запускаем.
   `scripts/bd update <id> --status review`.
2. Claude Code: сабагент `reviewer`, `model` = `models.reviewer` из `scripts/hydrate profile`:
   > «Ревью задачи <id>. Рабочая папка <путь worktree задачи> — сначала `cd` туда,
   > потом `scripts/hydrate review <id>`.»
   Другая модель: `(cd <worktree> && codex exec "$(scripts/hydrate review <id>)")`.
   Ревьюер занимает слот так же, как воркер.
3. Ответ начинается с `VERDICT: approve <sha>` или `VERDICT: reject <sha>`.
4. Записать вердикт (sha — из ответа; `scripts/land` сверит его с HEAD ветки):
   ```bash
   scripts/bd update <id> --status approved --set-metadata review=approved --set-metadata review_sha=<sha>
   scripts/bd update <id> --status in_progress --set-metadata review=rejected --set-metadata review_sha=<sha> \
     --set-metadata review_rejects=<n>
   scripts/bd comment <id> "review: <кратко замечания>"
   ```
5. `reject` 1 → новый воркер на ту же ветку с замечаниями; повторное ревью смотрит только новое.
   `reject` 2 → задача к лиду. «Хвосты» из ответа → новые задачи сразу (`scripts/bd create … -t task`).
6. `batch`-режим: ревьюер получает список `<id>:<worktree>` и отвечает вердиктом на каждую.
