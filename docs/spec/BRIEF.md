# BRIEF: FrameMesh

> Читается вместо SPEC. Детали — через `INDEX.md` в раздел `SPEC.md`; расхождения источников — `CONFLICTS.md`;
> приёмка — `ACCEPTANCE.md`; деление работы и вехи — `PHASE0.md`.

## Что делаем (§1.1)

P2P-рендер-ферма Blender Cycles, где каждый кадр оплачивается через Fiber на CKB Pudge Testnet: воркер шифрует
кадр ключом, который одновременно `payment_preimage` его инвойса, художник получает ключ, только заплатив, и
за ~20 мс проверяет кадр; жулик теряет доступ после первого плохого кадра, художник — не больше цены кадра.

## Топология (§3.3)

- Один VPS, Docker Compose, наружу только Caddy (HTTPS). 5 нод `fnn v0.10.1`:
  `Artist ──▶ Hub ──▶ W1/W2/W3`, Hub пирится с публичной нодой Pudge.
- Каналы Hub→Wi открывает Hub с `tlc_fee_proportional_millionths: 50000` (5%). Маршрут всегда Artist→Hub→Wi;
  `Δartist = Δworker + hub_fee` до shannon.
- coordinator: API и WS, очередь с одним live-джобом, эталоны, artist-agent на ноде Artist, Circuit Breaker,
  L1 anchor, Replay, метрики. 3 воркера с Blender на CPU. Web Studio. RPC `fnn` наружу закрыт, воркер видит
  только coordinator и свою ноду.

## Протокол кадра `k` (§4)

1. Coordinator рендерит эталон 128×72 при 4 spp и секретный тайл 64×64 в полном качестве; координаты тайла
   воркеру не уходят.
2. Воркер получает `{job_id, k, seed_k, spp, res}`, рендерит PNG, шифрует AES-256-GCM случайным 32-байтным
   `key`, `aad = job_id‖k‖node_id`.
3. Воркер: `new_invoice` на своей ноде с `payment_preimage = key`, `hash_algorithm: sha256`; `ct‖tag` → coordinator.
4. artist-agent: `parse_invoice` (сумма, payee, sha256, уникальность) → `send_payment` → `get_payment` до
   `Success` → preimage.
5. `packages/protocol`: `SHA-256(preimage) = payment_hash` → расшифровка → SSIM 128×72 → тайл (SSIM и
   Laplacian). PASS — воркеру следующий кадр; FAIL — бан до конца джоба, кадр в очередь с новым тайлом.
6. Браузер повторяет шаг 5 сам через WebCrypto; до оплаты кадра по сети идёт только шифротекст.
7. У воркера не больше одного кадра «оплачен, не проверен» — потеря от жулика ≤ 1 кадр.

## Скоуп P0 (§1.3)

- Стенд на Pudge: 5 нод, каналы, комиссия 5%, пиринг Hub; 3 воркера `blender -b --disable-autoexec` (CPU).
- Протокол, двухуровневый верификатор, Circuit Breaker, атаки `garbage` / `upscale` / `wrong_key` на W2,
  переназначение кадра.
- L1 через `@ckb-ccc/ccc`: Stake Cell на воркера, Reputation Cell с receipt джоба (anchor по кнопке).
- Web Studio: 3 сцены и загрузка `.blend` ≤ 25 МБ, Topology Bar, таймлайн с мозаикой шифротекста, Inspector,
  панель атак, Pause/Resume/Cancel, видео и ZIP, anchor, `/guide` (5 шагов + Real vs Simulated + метрики),
  Replay без backend. UI на английском.
- Add-on `framemesh_addon.py` на `urllib`. Эксплуатация: health, рестарты, rate limit, ребаланс, метрики.
- Не делаем: GPU, slashing, xUDT, CCH, Hosted LSP, WASM-ноду, mainnet. Видео, README-тексты, бизнес,
  user validation, CKBoost — люди.

## Настоящее и симулированное (§11)

Настоящее: ноды, каналы, мультихоп и комиссия на Pudge; рендер Blender; крипто и проверка в браузере;
верификатор и атаки; L1-транзакции; add-on. Помечено как симуляция: сторона художника (нода Artist и
artist-agent на нашем VPS), воркеры — наши контейнеры, ребаланс, подпись репутации coordinator-ом, тестовые
CKB, Replay — запись.

## Сроки (UTC)

- Сегодня 13.12. Код-фриз — **17.12 20:00**. Сдача — **18.12 23:59**, без продлений.
- Вехи: M0 — 14.12 06:00, M1 — 15.12 12:00, M2 — 16.12 18:00, M3 = код-фриз (PHASE0 §6).
- После фриза — только багфиксы и прогон на чистом clone.

## Деление (PHASE0 §2)

- naezo (~59 агент-часов): `root`, `protocol` (контракт), `web`, `addon`, `scenes`, `acceptance`
  (живой e2e, Playwright, `metrics.ts`, экспорт Replay).
- unwinned (~57): `fnn` (клиент и пробы), `coordinator` (включая artist-agent и L1), `worker`, `infra`
  (compose, ноды, каналы, Stake Cells, ребаланс).
- Контракт — `packages/protocol`: владелец naezo, правка экспортов — только с approve unwinned.

## Главные риски (§13)

1. Поля RPC сверены по `develop`, а не по `v0.10.1` — проба M0 до любого кода на них.
2. Несёт ли инвойс `v0.10.1` ключ получателя (проверка payee) — проба M0.
3. Детерминизм тайла: CPU, denoise off, один образ Blender, пороги калибруются по прогону.
4. Лаги Pudge при судействе — Replay; один live-джоб на стенд — очередь с ETA.
5. Тестовые CKB и VPS с доменом — от людей до конца M0.
6. RPC `fnn` без авторизации — только внутренние сети.
