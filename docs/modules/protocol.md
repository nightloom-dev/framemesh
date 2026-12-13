# Модуль protocol

- Владелец: naezo (см. OWNERS)
- Пути: `packages/protocol/`
- Контракты: `docs/architecture/contracts/protocol.md`
- Связанные ADR: ADR-0003, ADR-0005

## Назначение

Контракт и общий код всех сторон: типы HTTP/WS/воркера, константы, `aad`, blob, AES-GCM, SHA-256,
merkle, PNG-декодер, SSIM и tile-check (`verifyFrame`), фикстуры. Один код в Node и браузере.

## Публичный API

`@framemesh/protocol` (`src/index.ts`) и `@framemesh/protocol/fixtures` (`src/fixtures.ts`) — сигнатуры в
контракте. Всё, что не реэкспортирует `index.ts`, — внутреннее.

## Зависит от

Ни от чего: WebCrypto и `DecompressionStream` — глобальные в Node 22 и браузере.

## Заметки для воркера

- Новый экспорт или смена сигнатуры = ADR + approve unwinned: создай `decision` и стоп.
- Только erasable TS, относительные импорты с `.ts`; `node:*` в прод-коде запрещён (`npm run arch`).
- Тесты: `packages/protocol/src/*.test.ts` (vitest); в тестах `node:fs` можно.
