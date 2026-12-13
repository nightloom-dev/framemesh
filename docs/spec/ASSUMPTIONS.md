# Допущения

Дыры и противоречия в ТЗ, которые агент закрыл допущением. Каждое показывается на ближайшем демо.
Статусы: `open` (ждёт демо) · `confirmed` · `rejected` (→ задачи на переделку).

| ID | Дыра в ТЗ | Допущение | Веха | Статус |
| --- | --- | --- | --- | --- |
| A-1 | Что, если `SHA-256(preimage) ≠ payment_hash` | Отдельный вердикт `HASH_MISMATCH` (не причина CB): на сервере невозможен — `fnn` не завершит HTLC; в браузере ловит подмену данных сервером | M0 | open |
| A-2 | Формат refs, `k`, `ts` событий | `k` с 0; refs — JSON с PNG в base64; у событий WS есть `ts` (мс) для Replay | M0 | open |
| A-3 | Что такое `balances.hub` | Сумма `local_balance` Hub по всем его каналам: `Δartist = −(Δworkers + Δhub)` | M0 | open |
| A-4 | Нечитаемый PNG после расшифровки | `SSIM_FAIL` с `ssim: 0` (подпись Garbage) | M0 | open |
| A-5 | Фикстуры «JSON» (PHASE0 §4) | TS-объекты с `satisfies` в `@framemesh/protocol/fixtures`: JSON-импорт не проверяет литеральные типы | M0 | open |
