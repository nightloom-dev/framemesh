# Модуль addon

- Владелец: naezo (см. OWNERS)
- Пути: addon/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0003

## Назначение

Blender Add-on (SPEC §8.5): тонкий клиент на `urllib`, панель Render Properties → FrameMesh.

## Публичный API

- Панель `RENDER_PT_framemesh` (`bl_context='render'`), свойства сцены `framemesh_url`, `framemesh_price`
  (shannon, по умолчанию 15000000), оператор `framemesh.render` (пока заглушка с `report`).
- Зависимости: только stdlib и `bpy`.

## Зависит от

coordinator HTTP (`/api/jobs`, `/api/network`) — пока не используется.

## Заметки для воркера

Проба регистрации (framemesh-f9q.4, 2026-12-13 UTC):
- Blender 4.5.17 LTS (linux x64), `~/.cache/framemesh/blender/blender-4.5.17-linux-x64/blender`;
  tarball: https://download.blender.org/release/Blender4.5/blender-4.5.17-linux-x64.tar.xz (вне репо).
- Команда: `blender -b --factory-startup --python addon/test_register.py`
- Итог: печатает `OK`, код выхода 0; при провале печатает `FAIL: ...` и выходит с 1.
- Python-файлы eslint не проверяет: проверка только запуском Blender.
