# Модуль addon

- Владелец: naezo (см. OWNERS)
- Пути: addon/
- Контракты: docs/architecture/contracts/protocol.md
- Связанные ADR: ADR-0003, ADR-0009 (поля `width`, `height`, `spp` в `POST /api/jobs`)

## Назначение

Blender Add-on (SPEC §8.5): тонкий клиент на `urllib`, панель Render Properties → FrameMesh.

## Публичный API

- Установка: Blender → Edit → Preferences → Add-ons → Install from Disk → `addon/framemesh_addon.py` → включить.
- Панель `RENDER_PT_framemesh` (Render Properties → FrameMesh). Настройки сцены: `framemesh_url`
  (по умолчанию `http://localhost:8080`), `framemesh_price` — строка в CKB (по умолчанию `0.15`),
  переводится в целые shannons через `Decimal` (1 CKB = 10^8; не float, не IntProperty: лимит 2^31).
- Оператор `framemesh.render`: сохраняет копию .blend, multipart `POST /api/jobs` (`blend`, `frames` по
  диапазону сцены, `price`, `width`/`height` с учётом `resolution_percentage`, `spp` = `cycles.samples`),
  опрашивает `GET /api/jobs/:id` до `done`, скачивает `output.zip`, кладёт PNG в `scene.render.filepath`
  (как каталог). Шаг кадров должен быть 1 (кадр = `frame_start + k`). После рендера и по кнопке
  `framemesh.network` («Check network») статус каналов из `GET /api/network` пишется в свойство сцены
  `framemesh_network` и показывается в панели (draw в сеть не ходит); сбой статуса (в том числе чужая форма ответа, например
  `channels: [1]`) — только WARNING. При недоступном coordinator, HTTP-ошибке
  (текст `ApiError.error`), `failed`/`cancelled`, плохой цене — `report({'ERROR'})` и `{'CANCELLED'}`.
  Опрос синхронный: UI блокируется на время джоба (`# ponytail:` в коде; апгрейд — modal + timer).
- Пределы задаёт coordinator, аддон их не дублирует: на своей сцене spp ≤ 256, кадров ≤ 48, цена ≤ 10 CKB
  за кадр, ширина ≥ 128, высота ≥ 64 (`upload.ts`, `server.ts`). Сцена вне пределов (например, factory-сцена
  с большим числом кадров) получит 400, текст ошибки сервера аддон покажет как есть; если 400 называет отправленное поле (`spp`, `frames`, `price`, размер), после текста
  сервера добавляется « — » и подсказка: текущее значение и где оно меняется в Blender (таблица `HINTS`; пределов в ней нет).
  Неизвестный текст 400 — без подсказки. Шаги установки и пределы стенда показывает /guide.
- Зависимости: только stdlib и `bpy`.

## Зависит от

coordinator HTTP (`/api/jobs`, `/api/jobs/:id`, `/api/jobs/:id/output.zip`, `/api/network`).

## Заметки для воркера

Проба регистрации (framemesh-f9q.4, 2026-12-13 UTC):
- Blender 4.5.17 LTS (linux x64), `~/.cache/framemesh/blender/blender-4.5.17-linux-x64/blender`;
  tarball: https://download.blender.org/release/Blender4.5/blender-4.5.17-linux-x64.tar.xz (вне репо).
- Тест (заменил test_register.py): `blender -b --factory-startup -t 2 --python addon/test_render.py`, ~2 с, аддон ставится во временный `BLENDER_USER_SCRIPTS` (выставляет сам тест).
  Ставит аддон через `addon_install` + `addon_utils.enable`, поднимает мок coordinator (http.server в потоке),
  проверяет multipart, PNG, канал, исчезновение оператора и свойств после выключения. Сценарии ошибок:
  плохая цена, шаг кадров ≠ 1, 400 от `/api/jobs`, 404 от `output.zip`, `failed` и `cancelled`, 503 от
  `/api/network` и ответ с `channels: [1]`/`null` (рендер FINISHED + WARNING), битая запись zip,
  недоступный coordinator. `output.zip` читается не больше 1 GiB; ошибки zipfile — `FrameMeshError`. Печатает `OK` / `FAIL: ...`, код выхода 0 / 1.
  Пользовательская установка Blender не затрагивается.
- Python-файлы eslint не проверяет: проверка только запуском Blender.
