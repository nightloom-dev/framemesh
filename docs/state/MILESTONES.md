# Вехи

Веха = вертикальный срез, который можно запустить и посмотреть. Текущая — с `status: active`.
Статусы: planned · active · demo (ждёт гейтов) · done. Гейты выключены (хакатон): демо — сообщением
`to:human`. Сроки и деление — `docs/spec/PHASE0.md` §2, §6.

## M0: Монорепо, контракт v0, пробы, compose — status: active

- Эпик: framemesh-f9q (срок 2026-12-14 06:00Z)
- Гейты: нет (`gates = false`)
- Цель: корень монорепо, контракт `protocol` v0, пробы `fnn`/Blender/ccc и протокольные, compose 5 нод.
- Сценарии: AC-0.1, AC-0.2, AC-0.3.
- Критерии демо: `scripts/verify` зелёный на main локально и в CI; `contracts/protocol.md` и
  `contracts/fnn-rpc.md` согласованы лидами; заметки проб в `docs/architecture/contracts/`; допущения
  из `ASSUMPTIONS.md` показаны.
- Как запустить демо (половина naezo; половина unwinned — пробы fnn/Blender/ccc и compose — допишет он):
  `npm ci && scripts/verify` — зелёный гейт (AC-0.1); `npx vitest run packages/protocol` — фикстуры и
  крипта контракта (AC-0.3); `npx playwright test e2e/probe-m0.spec.ts` — пробы WebCrypto,
  `DecompressionStream`, `routeWebSocket`; `blender -b --factory-startup --python addon/test_register.py`
  (Blender 4.5.17) — проба add-on. Контракт: `docs/architecture/contracts/protocol.md`.
- Новые допущения: A-1…A-5
- Отчёт арх-аудита: —

## M1: Один джоб насквозь на Pudge, кадры расшифровываются в Studio — status: planned

- Эпик: framemesh-920 (срок 2026-12-15 12:00Z)
- Сценарии: AC-1…AC-4, AC-7, AC-8, AC-31, AC-32.
- Критерии демо: джоб из 10 кадров на Pudge от Studio до расшифрованного таймлайна; верификатор на
  тест-векторах трёх сцен; чистый clone.
- Как запустить демо: —

## M2: Атаки и CB, пауза, L1, загрузка, песочница — status: planned

- Эпик: framemesh-hez (срок 2026-12-16 18:00Z)
- Сценарии: AC-5, AC-6, AC-9…AC-15, AC-19…AC-22, AC-24, AC-25.
- Критерии демо: три атаки на W2 ловятся CB и видны в UI; Pause/Resume/Cancel; anchor на L1; загрузка
  `.blend` в песочнице.
- Как запустить демо: —

## M3: Replay, /guide, add-on, метрики, ребаланс, вёрстка — status: planned (код-фриз)

- Эпик: framemesh-ykp (срок 2026-12-17 20:00Z, код-фриз)
- Сценарии: AC-16…AC-18, AC-23, AC-26…AC-30.
- Критерии демо: Replay без backend с настоящей криптой; `/guide`; add-on; метрики на 30 кадрах;
  ребаланс; прогон на чистом clone.
- Как запустить демо: —
