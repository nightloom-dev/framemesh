# Модуль protocol

- Владелец: naezo (см. OWNERS)
- Пути: `packages/protocol/`
- Контракты: `docs/architecture/contracts/protocol.md`
- Связанные ADR: ADR-0003, ADR-0005, ADR-0009, ADR-0015

## Назначение

Контракт и общий код всех сторон: типы HTTP/WS/воркера, константы, `aad`, blob, AES-GCM, SHA-256,
merkle, PNG-декодер, SSIM и tile-check (`verifyFrame`), сводка метрик (`summarizeMetrics`), фикстуры.
Один код в Node и браузере.

## Публичный API

`@framemesh/protocol` (`src/index.ts`) и `@framemesh/protocol/fixtures` (`src/fixtures.ts`) — сигнатуры в
контракте. Всё, что не реэкспортирует `index.ts`, — внутреннее.

Общие константы (ADR-0015): `WORKER_IDS`, `ROGUE_MODES`, `JOB_ID_RE`, `MAX_BLEND_BYTES`, `MAX_FRAME_SIDE`;
тип `ReplayIndex` (файл `/replay/index.json`). Модули берут их отсюда, а не копируют.

## Зависит от

Ни от чего: WebCrypto и `DecompressionStream` — глобальные в Node 22 и браузере.

## Заметки для воркера

- Новый экспорт или смена сигнатуры = ADR + approve unwinned: создай `decision` и стоп.
- Только erasable TS, относительные импорты с `.ts`; `node:*` в прод-коде запрещён (`npm run arch`).
- Тесты: `packages/protocol/src/*.test.ts` и `test/vectors.test.ts` (векторы AC-2 на кадрах трёх сцен:
  `test/vectors/`, генератор `test/make-vectors.py`); в тестах `node:fs` можно.
- Тесты читают файлами (не импортом, INV-7 не нарушают) `packages/fnn/fixtures/live/paid-pair.json`
  (AC-1, владелец unwinned) и `apps/web/public/replay/synthetic/metrics.jsonl`: переедут — тест упадёт.
