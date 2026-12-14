# Архитектура framemesh

> Фиксируется в M0, проходит апрув на демо M0. Расхождение с кодом разбирает `arch-auditor`.

## Стек

Node 22 + TypeScript (erasable, запуск `node file.ts`), npm workspaces (ADR-0003); Fastify + `ws`
(coordinator); React + Vite (web); `fnn v0.10.1` на CKB Pudge, `@ckb-ccc/ccc` (L1); Blender 4.x CPU;
Docker Compose + Caddy на одном VPS; vitest, Playwright, dependency-cruiser. Детали — SPEC §3.1.

## Модули

| Модуль | Назначение | Владелец | Док |
| --- | --- | --- | --- |
| root | workspaces, TS, lint, vitest, Playwright, CI, `npm run` скриптов | naezo | ADR-0003 |
| protocol | контракт: типы, `aad`, AES-GCM, SHA-256, merkle, PNG, SSIM, `verifyFrame`, фикстуры | naezo | `docs/modules/protocol.md` |
| web | Studio, `/guide`, проверка кадров в браузере, Replay | naezo | — |
| addon | `framemesh_addon.py` на `urllib` | naezo | — |
| scenes | 3 демо-сцены `.blend` | naezo | — |
| acceptance | `verify-e2e.ts`, `metrics.ts`, `export-replay.ts`, `e2e/` | naezo | — |
| fnn | тонкий JSON-RPC клиент `fnn` | unwinned | `contracts/fnn-rpc.md` |
| coordinator | API/WS, очередь, эталоны, artist-agent, CB, L1, Replay-запись, метрики | unwinned | — |
| worker | рендер, шифрование, `new_invoice`, `PUT` blob, атаки | unwinned | — |
| infra | compose, ноды, каналы, Caddy, Stake Cells, ребаланс | unwinned | — |

## Границы и контракты

- Пакеты общаются только через точки входа `@framemesh/<пакет>`; apps друг друга не импортируют
  (INV-6…INV-11, dependency-cruiser).
- `@framemesh/protocol` — контракт всех сторон (`contracts/protocol.md`, ADR-0005), лист графа, без Node API.
- `@framemesh/fnn` — только сервер: coordinator, worker, скрипты infra; web его не импортирует.
- Стыки процессов: HTTP и WS coordinator (SPEC §6), blob `ct‖tag`, `infra/network.json`,
  `replays/<run>/` — их типы в protocol.

## Потоки данных

```
web ──HTTP/WS──▶ coordinator ──WS /ws/worker──▶ worker ─▶ Blender ─▶ AES-GCM ─▶ fnn Wi new_invoice
                     │  ▲                          └── PUT blob ct‖tag ──▶ coordinator
                     │  └─ artist-agent: parse_invoice → send_payment (Artist→Hub→Wi) → preimage
                     └─ verifyFrame (protocol) → frame_verified / circuit_breaker → web (повтор проверки)
```

Кадр: `assign` → рендер → шифрование ключом = preimage → инвойс → `frame_ready` → проверки инвойса →
оплата → preimage → `verifyFrame` → PASS (следующий кадр воркеру) или CB (бан, кадр в очередь с новым
тайлом). До `frame_paid(k)` наружу идёт только `ct‖tag`.

## Решения

См. `adr/`: 0003 — монорепо и границы; 0005 — контракт protocol v0; 0006 — coordinator рендерит эталоны,
запуская вход командной строки `apps/worker` дочерним процессом (без импорта между apps).
