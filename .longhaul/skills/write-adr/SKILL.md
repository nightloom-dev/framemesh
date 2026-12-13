---
name: write-adr
description: Записать архитектурное решение (ADR) по задаче decision, новой зависимости или смене контракта; обновить инварианты, allowlist и архитектуру; разблокировать задачу.
---

# write-adr

1. Номер: следующий после максимального в `docs/architecture/adr/` **на `origin/main`**
   (`git fetch -q && git ls-tree --name-only origin/main docs/architecture/adr/`); занятый номер
   `verify` (unique-numbers) отклонит. Файл `NNNN-<slug>.md` из `0000-template.md`: контекст, 2–3
   варианта, раздел `## Решение` (его воркер получит в пакете), последствия. ≤4000 символов.
2. Статус:
   - решение в своих модулях → `accepted`;
   - контракт или общее → `proposed`, сообщение соседу `bd create "ADR-NNNN: <суть>" -t message -l to:<сосед>`;
     `accepted` только после его ответа (комментарий в треде). До этого зависимые задачи стоят.
3. Последствия в файлы — в том же PR:
   - новое правило → строка в `INVARIANTS.md` **только с проверкой** `check:` (иначе это не инвариант,
     а пункт ADR); при необходимости — правило в `.dependency-cruiser.cjs` / арх-тест;
   - новая зависимость → `<пакет> ADR-NNNN` в `deps.allow`;
   - смена контракта → файлы в `contracts/` + задачи владельцам затронутых модулей;
   - `ARCHITECTURE.md` — итог без истории.
4. Закрыть decision: `bd close <id> --reason "ADR-NNNN" --suggest-next`.
5. PR ветки `lead/<м>-adr-NNNN`, после зелёного verify — мерж (`scripts/land <decision-id> --trust-ci`
   или `gh pr merge --squash`). Общий контракт: approve владельца второй стороны — его ответ в треде.
