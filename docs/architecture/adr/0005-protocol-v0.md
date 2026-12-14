# ADR-0005: Контракт protocol v0

- Статус: accepted (approve unwinned 2026-12-13 20:56Z, тред framemesh-wisp-aaq; добавления — ADR-0009)
- Дата: 2026-12-13
- Машина/автор: naezo (модуль protocol)
- Задача: M0, PHASE0 N2

## Контекст

`packages/protocol` — единственный стык web, coordinator, worker, add-on и acceptance (SPEC §3.2, §4.7, §6).
Нужны типы проводов, общая крипта и верификатор, одинаково работающие в Node 22 и Chromium (AC-3), и
фикстуры, которые используют моки web и тесты coordinator (AC-0.3).

## Варианты

1. Крипта на `node:crypto` + отдельная браузерная реализация. Два кода — риск расхождения вердиктов.
2. Только WebCrypto (`globalThis.crypto.subtle`) и `DecompressionStream` — есть и в Node 22, и в браузере.
3. PNG-декодер из npm (`fast-png`, `upng-js`, `pngjs`) — зависимость с `pako`/`zlib` ради ~100 строк.

## Решение

- Вариант 2: один код без встроенных модулей Node (`depcruise:protocol-isomorphic`). AES-256-GCM, nonce
  12 байт, тег 16 байт в конце шифротекста (как WebCrypto), SHA-256 — `crypto.subtle`.
- PNG-декодер свой на `DecompressionStream('deflate')`: без interlace, цвет 0/2/4/6, глубина 8/16 —
  то, что пишет Blender; остальное — ошибка декодирования. Экспортируются `decodePng`/`encodePng`:
  coordinator выбирает тайл по эталону (SPEC §4.1), web и тесты собирают синтетические кадры. Зависимостей нет.
- Типы — `src/types.ts`, константы — `src/constants.ts`; это контракт. Сводка, сигнатуры функций и
  форматы — `docs/architecture/contracts/protocol.md`.
- Фикстуры — TS-модуль `@framemesh/protocol/fixtures`: объект на каждый DTO §6.1, событие §6.2 и сообщение
  §6.3 с `satisfies <Тип>` (JSON-импорт расширяет литералы до `string` и `satisfies` не проверяет).
  Синтетическая запись Replay для web собирается из них.
- Форматы (SPEC §4.7 + допущения A-1…A-5): hex `0x` нижний регистр; shannon — целые числа; `aad` =
  UTF-8 `<job_id>:<k>:<worker_node_id>`; `description` инвойса = `<job_id>:<k>`; `job_id` —
  `[A-Za-z0-9_-]{1,64}`; события WS несут `ts` (мс) и поле `type`; токен воркера в HTTP —
  `Authorization: Bearer <token>`.
- Проба `e2e/probe-m0.spec.ts` (Playwright 1.66, Chromium 160, Node 22/24): AES-GCM и SHA-256 побайтно
  совпадают, `DecompressionStream('deflate')` читает zlib-поток, `routeWebSocket` подменяет WS (для AC-25).
- Провал расшифровки — `null`, не исключение. `verifyFrame`: всё, что прислал воркер, — вердикт; негодный
  эталон (баг coordinator-а) — исключение, без CB. Кадр ограничен `MAX_FRAME_PIXELS` до распаковки.

## Последствия

- Инварианты: INV-10 `protocol-isomorphic` (ADR-0003).
- Зависимости: нет.
- Затронуты web, coordinator, worker, acceptance. Правка экспортов — новый ADR naezo + approve unwinned;
  внутренности (SSIM, декодер) — без approve, если сигнатуры и тест-векторы прежние.
