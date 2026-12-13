# INDEX: карта SPEC

> Карточка задачи ссылается на раздел строкой `read: docs/spec/SPEC.md#4.3` (подраздел) или `#4.` (весь
> раздел, с точкой). Модули — по `OWNERS` (PHASE0 §1): naezo — `root`, `protocol`, `web`, `addon`, `scenes`,
> `acceptance`; unwinned — `fnn`, `coordinator`, `worker`, `infra`. «все» — читают все модули.
> Расхождения источников — `CONFLICTS.md#R-<n>`, сценарии — `ACCEPTANCE.md#AC-<n>`.

## Разделы

| § | Тема | Модули |
| --- | --- | --- |
| 1.1 | продукт, аудитория, почему Fiber | все (web — тексты UI) |
| 1.2 | сроки, правила хакатона для кода | все |
| 1.3 | скоуп P0, что не делаем | все |
| 1.4 | термины | все |
| 2.1 | каналы, ликвидность, мультихоп | fnn, coordinator, infra |
| 2.2 | версия `fnn`, сеть, клиент RPC | fnn, infra, coordinator, worker |
| 2.3 | используемые RPC, `sha256`, `max_fee_amount` | fnn, coordinator, worker, infra |
| 2.4 | CKB cells, Type ID, `@ckb-ccc/ccc` | coordinator, infra |
| 3.1 | стек | все |
| 3.2 | раскладка репо, роли компонентов | все; root |
| 3.3 | топология, каналы, `network.json`, сети compose | infra, coordinator, worker, web (Topology Bar) |
| 4.1 | подготовка эталонов и тайла | coordinator, protocol |
| 4.2 | dispatch, доставка сцены, рендер | coordinator, worker |
| 4.3 | шифрование, `new_invoice` | worker, protocol |
| 4.4 | оплата: проверки инвойса, `send_payment`, `get_payment` | coordinator |
| 4.5 | проверка, авторитетный вердикт, проверка в браузере | protocol, coordinator, web |
| 4.6 | инварианты протокола | все; acceptance |
| 4.7 | форматы blob, `aad`, hex, суммы | protocol, worker, coordinator, web |
| 5.1 | уровни проверки и пороги | protocol, coordinator, web |
| 5.2 | детерминизм тайла, калибровка | protocol, worker, coordinator, scenes |
| 5.3 | Circuit Breaker | coordinator, web |
| 5.4 | атаки `garbage`/`upscale`/`wrong_key` | worker, coordinator, web, acceptance |
| 6.1 | HTTP API | coordinator, protocol, web, addon, acceptance |
| 6.2 | события `/ws/jobs/:id` | protocol, coordinator, web, acceptance |
| 6.3 | протокол `/ws/worker` | protocol, coordinator, worker |
| 6.4 | lock, очередь, Pause/Resume/Cancel, rate limit | coordinator, web, acceptance |
| 7.1 | Worker Stake Cell | infra (`register-workers.ts`), coordinator, acceptance |
| 7.2 | Reputation Cell, anchor, `merkle_root` | coordinator, web, acceptance |
| 7.3 | ограничения L1 в MVP | coordinator, web (§11) |
| 8.1 | команда Blender | worker, coordinator |
| 8.2 | песочница | worker, coordinator, infra |
| 8.3 | загрузка `.blend` | coordinator, web |
| 8.4 | демо-сцены | scenes, worker |
| 8.5 | Blender Add-on | addon, coordinator |
| 9.1 | главный экран Studio | web |
| 9.2 | `/guide` | web |
| 9.3 | требования к виду | web, acceptance |
| 9.4 | Replay | web, coordinator (запись), acceptance (`export-replay.ts`) |
| 10.1 | деплой, healthcheck | infra, coordinator |
| 10.2 | ребаланс | coordinator, infra (`rebalance.ts`) |
| 10.3 | метрики | coordinator (JSONL), acceptance (`metrics.ts`), web |
| 10.4 | `.env.example` | все |
| 10.5 | безопасность (ссылки) | infra, coordinator, worker |
| 11. | настоящее и симулированное | web, все тексты |
| 12. | уровни тестов | acceptance, все |
| 13. | риски | все |

## По модулям

| Модуль | Пути | Читать первым |
| --- | --- | --- |
| root | корень монорепо, CI | 3.1, 3.2, 1.2, 10.4 |
| protocol | `packages/protocol/` | 4.3–4.7, 5.1, 5.2, 6.1–6.3 |
| web | `apps/web/` | 9.1–9.4, 4.5, 5.3, 5.4, 6.1, 6.2, 11. |
| addon | `addon/` | 8.5, 6.1 |
| scenes | `scenes/` | 8.4, 5.2, 8.1 |
| acceptance | `scripts/verify-e2e.ts`, `metrics.ts`, `export-replay.ts` | ACCEPTANCE, 4.6, 6.1, 6.2, 10.3, 9.4 |
| fnn | `packages/fnn/` | 2.1–2.3 |
| coordinator | `apps/coordinator/` | 4.1–4.6, 5.3, 6.1–6.4, 7., 10.2, 10.3 |
| worker | `apps/worker/` | 4.2, 4.3, 5.4, 6.3, 8.1, 8.2 |
| infra | `infra/`, `setup-channels.ts`, `register-workers.ts`, `rebalance.ts` | 3.3, 2.2, 2.3, 7.1, 8.2, 10.1, 10.2 |

Источники напрямую почти не нужны: всё нужное для кода — в SPEC. Исключение — справка по Fiber и ссылки на
доки (`sources/HACKATHON.md`, раздел «Техническая база Fiber»).
