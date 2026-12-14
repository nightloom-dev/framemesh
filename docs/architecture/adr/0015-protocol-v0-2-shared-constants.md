# ADR-0015: Контракт protocol v0.2 — общие константы вместо копий в модулях

- Статус: accepted (approve unwinned 2026-12-14 17:53Z, тред framemesh-wisp-3l7)
- Дата: 2026-12-14
- Машина/автор: naezo (владелец `packages/protocol`)
- Задачи: framemesh-ykp.17 (арх-аудит M2/M3)

## Контекст

Арх-аудит M2/M3 нашёл литералы контракта, продублированные в модулях (AGENTS.md, правило 8): список
воркеров `['w1','w2','w3']` (coordinator — пять файлов, worker, fnn, web, scripts), шаблон `job_id`
(coordinator, worker — два файла, `scripts/export-replay.ts`), предел размера `.blend` (web и coordinator),
предел стороны кадра 8192 (закрытый `MAX_SIDE` в `png.ts` и две копии в coordinator), режимы rogue
(coordinator и worker). Тип файла `/replay/index.json` (ADR-0009 п. 7) описан только в web, а пишет файл
`scripts/export-replay.ts` без типа. Значения сейчас совпадают (сверено аудитом), но расхождение одной
копии ломает согласие сторон молча: например, web пропустит файл, который coordinator отклонит.

## Решение

Добавить в `@framemesh/protocol` (только добавления; формат на проводе и существующие экспорты не меняются):

| Экспорт | Значение |
| --- | --- |
| `WORKER_IDS: readonly WorkerId[]` | `['w1', 'w2', 'w3']` |
| `ROGUE_MODES: readonly RogueMode[]` | `['wrong_key', 'garbage', 'upscale']` |
| `JOB_ID_RE: RegExp` | `/^[A-Za-z0-9_-]{1,64}$/` — id джоба и имя записи Replay |
| `MAX_BLEND_BYTES` | `25 * 1024 * 1024` |
| `MAX_FRAME_SIDE` | `8192` — предел стороны кадра в `decodePng` |
| `type ReplayIndex` | `{ default: string; outputs?: Record<string, ('mp4' \| 'zip')[]> }` |

Копии в модулях заменяются импортом: web и `scripts/` — сразу (naezo), coordinator, worker и fnn — задачей
владельцу (не блокирует: значения совпадают).

## Отклонено

- `isCoordinatorMessage` (предложение аудита) — потребителя нет.
- Проверка «литерал контракта не повторяется» машинным правилом — регулярка по строкам кода даёт ложные
  срабатывания в тестах и фикстурах; хватит общего источника.

## Последствия

Новая константа контракта заводится в `packages/protocol/src/constants.ts`, а не рядом с первым
потребителем. Сводка в `contracts/protocol.md` дополнена разделом «Константы».
