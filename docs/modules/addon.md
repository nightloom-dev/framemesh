# Модуль addon

- Владелец: naezo (см. OWNERS)
- Пути: addon/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0003

## Назначение

Blender Add-on (SPEC §8.5): тонкий клиент на `urllib`, панель Render Properties → FrameMesh.

## Публичный API

- Установка: Blender → Edit → Preferences → Add-ons → Install → `addon/framemesh_addon.py` → включить.
- Панель `RENDER_PT_framemesh` (Render Properties → FrameMesh). Настройки сцены: `framemesh_url`
  (по умолчанию `http://localhost:8080`), `framemesh_price` — строка в CKB (по умолчанию `0.15`),
  переводится в целые shannons через `Decimal` (1 CKB = 10^8; не float, не IntProperty: лимит 2^31).
- Оператор `framemesh.render`: сохраняет копию .blend, multipart `POST /api/jobs` (`blend`, `frames` по
  диапазону сцены, `price`, `width`/`height` с учётом `resolution_percentage`, `spp` = `cycles.samples`),
  опрашивает `GET /api/jobs/:id` до `done`, скачивает `output.zip`, кладёт PNG в `scene.render.filepath`
  (как каталог), читает статус каналов из `GET /api/network`. При недоступном coordinator, HTTP-ошибке
  (текст `ApiError.error`), `failed`/`cancelled`, плохой цене — `report({'ERROR'})` и `{'CANCELLED'}`.
  Опрос синхронный: UI блокируется на время джоба (`# ponytail:` в коде; апгрейд — modal + timer).
- Зависимости: только stdlib и `bpy`.

## Зависит от

coordinator HTTP (`/api/jobs`, `/api/jobs/:id`, `/api/jobs/:id/output.zip`, `/api/network`).

## Заметки для воркера

Проба регистрации (framemesh-f9q.4, 2026-12-13 UTC):
- Blender 4.5.17 LTS (linux x64), `~/.cache/framemesh/blender/blender-4.5.17-linux-x64/blender`;
  tarball: https://download.blender.org/release/Blender4.5/blender-4.5.17-linux-x64.tar.xz (вне репо).
- Тест (заменил test_register.py): `blender -b --factory-startup -t 2 --python addon/test_render.py`, ~2 с.
  Ставит аддон через `addon_install` + `addon_utils.enable`, поднимает мок coordinator (http.server в потоке),
  проверяет multipart, PNG, канал, плохую цену, failed-джоб, недоступный coordinator, исчезновение
  оператора и свойств после выключения. Печатает `OK` / `FAIL: ...`, код выхода 0 / 1.
  Копия аддона ставится в `~/.config/blender/<ver>/scripts/addons` и по окончании удаляется.
- Python-файлы eslint не проверяет: проверка только запуском Blender.
