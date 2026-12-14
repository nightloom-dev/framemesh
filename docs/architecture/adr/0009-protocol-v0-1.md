# ADR-0009: Контракт protocol v0.1 — добавления после первого живого стенда

- Статус: accepted
- Дата: 2026-12-14
- Машина/автор: naezo (модуль protocol); согласовано с unwinned в тредах framemesh-wisp-aaq, -0nh, -pak, -c7y, -ten
- Задачи: framemesh-920.16, framemesh-920.53

## Контекст

Сосед собрал coordinator и worker против контракта v0 (ADR-0005) и прогнал Studio на настоящем coordinator.
Нашлось: воркеру негде взять цену кадра для `new_invoice`; время рендера и шифрования знает только воркер;
`decodePng` принимал PNG с довеском после `IEND` и с двумя `IHDR` (кадр проходил проверку и оплату, а ffmpeg
на нём падал); загрузке `.blend` нужны разрешение и spp; значок «Live Pudge Testnet» горит и на подменной сети;
вход `@framemesh/fnn/fixtures` (FakeFnn) ничем не закрыт от прод-кода.

## Решение

1. `AssignMessage.price?: Shannons` — сумма инвойса кадра. `FrameReadyMessage.render_ms?`, `encrypt_ms?` —
   замеры воркера для `FrameMetrics`. Поля необязательные: посадка не ломает сборку чужих модулей;
   `isWorkerMessage` проверяет их при наличии (конечные числа ≥ 0). Отправители заполняют всегда.
2. `NetworkInfo.simulated?: boolean` — `true`, когда сеть Fiber подменена (локальный стенд); Studio тогда не
   пишет «Live Pudge Testnet».
3. Multipart `POST /api/jobs`: кроме `blend`, `frames`, `price` — необязательные `width`, `height`, `spp`
   (умолчания coordinator: 384×216, 16 spp; ширина ≥ `REF_WIDTH`, высота ≥ `TILE_SIZE`, площадь ≤ `MAX_FRAME_PIXELS`).
4. `decodePng` строгий: первый чанк — `IHDR`, `IHDR` один, чанк не выходит за конец данных, `IDAT` идут подряд,
   `IEND` пустой и после него нет байтов; чанки — только из списка `IHDR PLTE tRNS IDAT IEND eXIf oFFs pHYs tEXt
   zTXt iTXt tIME` (анимация APNG и чанки цвета `gAMA cHRM iCCP sRGB` отклоняются: с ними браузер показал бы не то,
   что проверено). Иначе исключение; по правилу «кто виноват» кадр воркера получает `SSIM_FAIL`, негодный эталон —
   исключение.
5. INV-9 расширен: прод-код не импортирует `fixtures.ts` и `fake*.ts` пакетов (то же правило depcruise).
6. ADR-0005 переходит в `accepted` (approve unwinned 2026-12-13 20:56Z).

## Альтернативы

- Обязательные поля сразу — отклонено: типы и guard сломали бы сборку и стенд соседа в момент посадки.
- Резать PNG по `IEND` у каждого потребителя (coordinator, Studio) — отклонено: три места вместо одного, а
  проверку кадра это не чинит.
- Флаг доступности `output.mp4` в `JobInfo` — не вводим: Studio хватает `preload="none"` и обработки ошибки.

## Последствия

Сосед: слать `price` в `assign` и замеры в `frame_ready`, `simulated: true` на локальном стенде; после этого
лид добавляет `price` в фикстуру `assign`. Строка о полях multipart в `ASSUMPTIONS.md` — за unwinned.
