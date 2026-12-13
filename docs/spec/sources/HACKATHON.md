# Show Me the Use Case: Fiber Network Product Hackathon

Сводка всей информации по хакатону. Собрано 2026-12-13.

Источники: [анонс на Nervos Talk](https://talk.nervos.org/t/show-me-the-use-case-fiber-network-product-hackathon-announcement/11371), [кампания на CKBoost](https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450), [fiber-hackathon-docs](https://github.com/RetricSu/fiber-hackathon-docs), [Fiber Showcase](https://www.fiber.world/showcase).

---

## TL;DR

- **Дедлайн: пятница, 18 декабря 2026, 23:59 UTC.** Продлений не будет. На 13 декабря остаётся ~5 дней.
- Нужен **user-facing продукт** на Fiber Network, а не инфраструктура. Инфра-проекты не допускаются.
- Проект должен быть **новым**: старые или переделанные проекты не участвуют в призах.
- Сдаём: **хостед-интерфейс**, **видео-демо**, бизнес-часть (аудитория, рынок, PMF, привлечение пользователей, GTM) и техническое описание того, как используется Fiber.
- Голые пропозалы не принимаются, нужен **работающий демо**. Явно указать, что работает по-настоящему, а что замокано.
- Призовой фонд **$20,000**, 1 место **$6,500**. Отдельный приз **Best Team $1,000**.
- Код можно не открывать, но его надо дать судьям в приватном доступе.
- Судьи смотрят на продуктовое мышление: конкретная аудитория, реальная боль, путь на рынок и UX, а не только на технологию.

---

## Ключевые детали

| | |
|---|---|
| Организатор | Nervos Community Catalyst |
| Поддержка | CKB Association (CKB DevRel, CKB, Fiber teams) |
| Бизнес-партнёр | [BlockDev](https://x.com/blockdev_org), эксперты из MDI Ventures и BRI Ventures |
| Регистрация | с 27 ноября |
| Подготовка, воркшопы | 30 ноября – 4 декабря |
| Хакатон | 4 – 18 декабря (2 недели) |
| Часовой пояс | все даты в UTC |
| Платформа | [CKBoost](https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450) (кампания закрывается 19.12) |
| Призовой фонд | $20,000 |
| Участие | соло или команда, команды очень приветствуются |
| AI-компенсация | до $20 на AI-инструменты для успешных сабмитов |
| Участников | 100+ подтверждённых на 5 декабря |
| Поддержка | [Build on CKB Telegram](https://t.me/+FpFa74ubID4xNzg0), Fiber DevRel; почта организатора: neon@nervos.community |

Это продолжение хакатона [Gone in 60ms: Fiber Network Infrastructure Hackathon](https://talk.nervos.org/t/gone-in-60ms-fiber-network-infrastructure-hackathon-announcement) (1–15 июля 2026), где делали инфраструктуру. Сейчас нужны продукты поверх неё.

---

## Миссия

> Build a user-facing product on Fiber Network that solves a real problem for a clearly defined audience.

Организаторы просят думать как предприниматели: связать техническую экспертизу с реальной проблемой и бизнес-возможностью. Сильный проект:
- называет конкретную аудиторию;
- обосновывает спрос и product-market fit;
- показывает, как пользователей найти, вовлечь и онбордить;
- объясняет, почему для решения нужен именно Fiber.

Направления для вдохновения (это не категории, все проекты судят вместе):
- региональные и трансграничные платежи;
- merchant checkout и commerce;
- игры и цифровые товары;
- социальные и комьюнити-платежи;
- metered services и pay-as-you-go доступ.

---

## Правила

1. Можно участвовать соло или командой.
2. **Призы только для новых проектов.** Существующие или переделанные проекты не допускаются.
3. **Только viable user-facing продукты.** Инфраструктурные проекты не допускаются.
4. Код можно не открывать, но его нужно дать судьям в приватном доступе.
5. Плагиат ведёт к дисквалификации.
6. Все сабмиты подаются только через CKBoost.
7. Продлений дедлайна нет. Сабмит после дедлайна без предварительного разрешения может лишиться права на приз.
8. Для пост-хакатонной поддержки (менторство VC и т.п.) нужна **команда**. Размер команды на оценку не влияет.

---

## Что сдавать (Deliverables)

- Project summary.
- Target audience, market research, product-market fit, user acquisition strategy.
- Название команды и участники.
- **Хостед-интерфейс продукта** (публичный URL).
- **Видео-демо**: продукт в действии, включая Fiber-функциональность, которая может быть недоступна через хостед-интерфейс.
- Technical breakdown с объяснением, как проект использует Fiber.
- Future roadmap и go-to-market strategy.
- Заявка на AI allowance (если есть).

Важно:
- Нужны работающие демо, текстовые пропозалы не принимаются.
- Явно указать, что работает полностью, а что замокано или симулировано.
- **Общего публичного LSP не будет.** Fiber-ноду (или LSP) запускаем сами: локально или на своём публичном сервере. Хостед-интерфейс плюс видео считаются достаточными, даже если Fiber-часть в проде не крутится.

### Квесты на CKBoost

| Квест | Очки | Суть |
|---|---|---|
| Registration | 100 | Контакты, чтобы попасть в каналы коммуникации |
| Share your project details | 1000 | Описание проекта и почему он важен. Обязательные поля: команда, целевые пользователи, решаемая проблема, путь к бизнесу, **market research**, **user validation**, **go-to-market**, **как используется Fiber**. Чисто AI-сгенерированные ответы оцениваются низко |
| Project submission | 1000 | Финальные детали проекта и вся документация. Картинки и видео не прикреплять, давать внешние ссылки |

Точные названия полей формы видны только после подключения кошелька на CKBoost. Для квестов нужны тестнет CKB из [Pudge Faucet](https://faucet.nervos.org/).

---

## Критерии оценки

1. Functional completeness
2. User flow and experience
3. Relevance to Fiber Network and CKB
4. Technical soundness
5. User friendliness
6. Market viability
7. Documentation quality
8. Practical usefulness
9. Potential for further development

Больше половины критериев про продукт и UX, а не про технологию.

---

## Призы

| Место | Приз |
|---|---|
| 1 | $6,500 |
| 2 | $4,000 |
| 3 | $3,000 |
| 4 | $2,000 |
| 5 | $1,000 |
| Commendation ×5 | $500 каждому |
| Best Team | $1,000 |

После хакатона призёров приглашают на сессию с VC-советниками (BRI Ventures, MDI Ventures) обсудить следующие шаги.

---

## Воркшопы недели регистрации (что ценят судьи и VC)

### [Building a Successful Blockchain Startup](https://youtu.be/-06aWaIQ04c), Markus Liman Rahardja (CEO BRI Venture)
- Начинать с проблемы: реальной, болезненной, частой или дорогой. Блокчейн здесь инструмент, а не цель.
- Говорить с потенциальными клиентами: их нужды, текущие альтернативы, готовность перейти.
- Value proposition формулировать через выгоды для пользователя, а не через фичи.
- PMF: возвращающиеся пользователи важнее активности, купленной инсентивами.
- Оценить рынок: TAM, SAM, SOM.
- Учитывать UX, безопасность, регуляторику, комьюнити, токен-дизайн и финансирование. Работать в цикле build, measure, learn.

### [Introduction to CKB development](https://youtu.be/qteVuDGQbTc), RetricSu (CKB DevRel)
- Generalised UTXO, Cell model, CKB-VM, PoW. Транзакции строятся off-chain, цепь их проверяет.
- Пример paid-reading app: права доступа представлены Cell-ами, их можно покупать, передавать и апгрейдить.
- Устройство Cell: Capacity, Data, Lock Script, Type Script.
- Локальная разработка: OffCKB, тестовые кошельки, Type ID.
- CCC (JS/TS SDK) для кошельков и транзакций. Направления: Spore, RGB++, Fiber.

### [Introduction to Fiber Network and Hosted LSP](https://youtu.be/e_rr0K62XxY), jjy (CKB Dev)
- Fiber: off-chain платёжный слой на CKB. Сценарии: микроплатежи, торговля игровыми предметами, оплата AI-сервисов.
- CKB даёт безопасность и финальный сеттлмент. Поддерживается нативный CKB и пользовательские ассеты (UDT).
- Каналы: открытие и закрытие on-chain, обновления баланса off-chain.
- Multi-hop: маршрут требует достаточной направленной ликвидности, роутинговые ноды берут комиссию.
- Invoice → HTLC (time-lock) → получатель раскрывает preimage. Non-custodial.
- Hosted LSP для мобильных кошельков: LSP может временно держать условный платёж, пока кошелёк офлайн, но кошелёк должен переподключиться и подписать до дедлайна time-lock.

### [What Makes a Startup Investable?](https://youtu.be/UeVrk3Q4Zg0), Alvin Evander (MDI Ventures)
- Инвестор оценивает 6 областей: team, market, solution, monetisation, traction, defensibility.
- Founder–market fit, взаимодополняющие навыки, скорость исполнения.
- Recurring revenue, gross margin, CAC против LTV.
- Платящие клиенты и retention важнее фолловеров и активности от аирдропов.
- Защитимость: network effects, каналы дистрибуции, собственные данные, switching costs.
- Красные флаги: решение без проблемы, token-first без пользователей, part-time основатели, неясная структура владения.

---

## Правила работы с AI (от chenyukang)

Неотредактированный AI-контент в квестах легко заметить, и он получает низкие оценки.

**Делать:**
- Понимать каждое принятое изменение и уметь объяснить, как оно работает и что может сломаться.
- Держать узкий скоуп: одна понятная проблема, сначала core flow.
- Писать простой код, удалять лишние зависимости и абстракции.
- Делать простой и аккуратный UI, чтобы core flow было легко найти.
- Демо должно запускаться локально. Явно отметить моки и внешние зависимости.
- Полезный README: что делает проект, как использует Fiber, требования, точные шаги запуска, примеры конфигурации, ограничения. Писать самим.
- Тестировать главный флоу и важные ошибки. Прогнать команды из README на чистом checkout.

**Не делать:**
- Сабмитить то, что не проверили и не можете объяснить.
- Превращать каждую подсказку AI в фичу.
- Верить сгенерированному коду без проверки API, зависимостей, обработки ошибок и безопасности.
- Останавливаться на успешной сборке или скриншоте. Нужен end-to-end.
- Сдавать непроверенный README, сгенерированный AI.

---

## Техническая база Fiber

### Что такое Fiber
Payment-channel network на CKB, аналог Bitcoin Lightning, но multi-asset (CKB, UDT, RGB++ ассеты, стейблкоины), с cross-chain (Lightning ↔ Fiber через CCH) и программируемыми условными платежами.

Возможности:
- очень дешёвые микроплатежи;
- мгновенные свопы между ассетами, если есть путь по каналам;
- приватность: платёж видят только участники;
- hold invoices, adaptor signatures, x402/L402-пейволлы.

Ментальная модель:
- канал — это общее состояние двух сторон, а не запись в леджере на каждый платёж;
- для роутинга нужна ликвидность в нужном направлении. Путь может существовать, но платёж всё равно упадёт из-за capacity;
- отправлять можно только с баланса на своей стороне канала. Чтобы получать, нужна inbound-ликвидность на стороне контрагента;
- on-chain CKB-транзакции медленные и финальные, Fiber-платежи быстрые и требуют ликвидности.

### Версии (на 2026-12-13)

| Версия | Дата | Статус |
|---|---|---|
| v0.10.1 | 2026-11-13 | stable, **без Hosted LSP** |
| v0.11.0-rc1 | 2026-11-27 | pre, Hosted LSP (под неё написаны доки и `fiber-lsp-sdk@0.1.1`) |
| v0.11.0-rc2 | 2026-12-02 | pre, RPC и LSP API могут отличаться от rc1 |

Hosted LSP только на devnet/testnet.

### Варианты архитектуры

Платёж в Fiber всегда идёт между двумя нодами. Сервисная (merchant) сторона почти всегда держит ноду FNN на сервере, а бэкенд ходит в неё по JSON-RPC (`@ckb-ccc/fiber`, `@fiber-pay/sdk`). Варианты различаются тем, **где живёт нода пользователя и у кого его ключи**.

| # | Где нода пользователя | Ключи | Онбординг | Статус и оговорки |
|---|---|---|---|---|
| 1 | **Своя нода FNN** (CLI, [Fiber Studio](https://github.com/chukwuma619/fiber-studio), installer). Приложение ходит в неё по RPC, как в fiber-game | у пользователя | тяжёлый, для гиков, операторов и агентов | stable v0.10.1 |
| 2 | **WASM-нода во вкладке браузера** (`@nervosnetwork/fiber-js`), как в EV charging demo: вход через Passkey, без seed phrase | у пользователя, в браузере | лёгкий: открыл сайт и работаешь | нужны COOP/COEP, тяжёлый бандл, нода живёт только пока открыта вкладка. [Интерактивный туториал](https://www.fiber.world/docs/build/connect-wasm-node) |
| 3 | **WASM-нода в расширении браузера** (Offscreen Document) | у пользователя | установка расширения | только Chrome/Chromium, демо под 0.10.1 требует доработки CSP. [Docs](https://www.fiber.world/docs/build/browser-extension) |
| 4 | **Нативно встроенная нода** через `fiber-ffi` (Android, iOS, desktop) | у пользователя | обычное приложение | экспериментально, пиннинг на fnn v0.9.0-rc2, с пирами 0.10.x несовместимо без обновления. [Docs](https://www.fiber.world/docs/build/ffi/ffi-user-guide) |
| 5 | **Hosted LSP**: логика канала на LSP, кошелёк только подписывает | у пользователя | лёгкий, подходит для мобильных | только v0.11.0-rc, devnet/testnet, LSP поднимаем сами |
| 6 | **Custodial**: одна нода приложения на всех, у пользователей внутренние балансы (модель Wallet of Satoshi) | у оператора | самый лёгкий | доверие к оператору. По Fiber идут только платежи между приложением и внешними нодами |
| 7 | **Через Lightning (CCH, Cross-Chain Hub)**: пользователь платит из обычного BTC Lightning-кошелька, получатель принимает в Fiber (и наоборот) | у пользователя, в его LN-кошельке | лёгкий для тех, у кого уже есть LN | RPC помечен как «demonstration», на тестнете cWBTC ([faucet](https://faucet-cwbtc.ckb.dev)). [RPC](https://www.fiber.world/docs/api-reference/cross-chain/cch), [Cross-chain HTLC](https://www.fiber.world/docs/res/cross-chain-htlc) |

Отдельный случай **agent-to-agent / machine-to-machine**: обе стороны — серверные ноды (боты, AI-агенты, IoT). По сути это вариант 1, где у пользователя вообще нет UI.

Для демо часто поднимают несколько нод на своём сервере и играют за обе стороны (как в docker-compose с 3 нодами). Это допустимо, но в сабмите такое надо явно пометить как симуляцию пользовательской стороны.

Паттерны платежей (поверх любого варианта), из [интерактивных туториалов](https://www.fiber.world/docs/build/interactive-tutorials): обычный invoice, multi-hop, однонаправленный канал (стриминг), **hold invoice** (escrow, ставки), **pay for a verified result** (оплата за проверенный результат), **unlock encrypted data with a payment** (preimage как ключ расшифровки), оплата в cWBTC, L402/x402-пейволл.

### SDK и библиотеки

| Пакет | Назначение |
|---|---|
| `@ckb-ccc/fiber` | официальный JS/TS SDK поверх существующей ноды (`FiberSDK`, `getNodeInfo()`, каналы, инвойсы, платежи). На npm только canary-версии |
| `@fiber-pay/sdk` (0.3.3) | community, типизированное API для приложений, L402-middleware (`createL402Middleware`, `FiberRpcClient`, `MacaroonService`) |
| `@fiber-pay/react` | community React hooks и компоненты для платёжных флоу |
| `@fiber-pay/cli` | community CLI, AI-friendly |
| `fiber-lsp-sdk` (TS, 0.1.1) | community, Hosted LSP для браузера и Node.js. Нужен Node 24+, таргет v0.11.0-rc1 |
| `fiber-lsp-sdk` (Rust crate) | официальный signer SDK для нативных кошельков с Hosted LSP |
| `@nervosnetwork/fiber-js` | низкоуровневый WASM-рантайм ноды для браузера |
| `@ckb-ccc/ccc`, `@ckb-ccc/connector-react` | CKB-кошельки, транзакции, ассеты, UI-коннектор |

### Инструменты
- `fnn-cli`: `info`, `peer list_peers`, `channel list_channels` и т.д.
- `ckb-cli`: экспорт ключей для FNN.
- [CKB Faucet](https://faucet.nervos.org/): тестнет CKB.
- [fiber-demo-startup (docker-compose, 3 ноды + фронт)](https://github.com/HappySonnyDev/fiber-demo-startup/tree/demo-0.8): самый быстрый способ поднять локальную сеть.
- [Fiber Node Installer](https://github.com/tecmeup123/fiber-node-installer), [Fiber Studio](https://github.com/chukwuma619/fiber-studio): GUI-установка ноды.
- [Fiber Dashboard](https://dashboard.fiber.channel/): состояние сети.

### Онбординг-путь (из fiber-hackathon-docs)
0. Концепции, 10–15 минут: [What is Fiber](https://www.fiber.world/docs), [How it works](https://www.fiber.world/docs/how-it-works), [Light paper](https://www.fiber.world/docs/res/light-paper), [Glossary](https://www.fiber.world/docs/res/glossary).
1. Quick start, 30–60 минут: [Run a node](https://www.fiber.world/docs/quick-start/run-a-node) (готовый бинарник) или docker-compose.
2. Первый платёж, 1–2 часа: [Basic transfer](https://www.fiber.world/docs/quick-start/basic-transfer), [Stablecoin](https://www.fiber.world/docs/quick-start/transfer-stablecoin), [Multi-hop](https://www.fiber.world/docs/quick-start/multi-hop-transfer), [Network resources](https://www.fiber.world/docs/quick-start/network-resources).
3. SDK, 2–4 часа: [Toolchain](https://www.fiber.world/docs/build/toolchain), [JS SDK](https://www.fiber.world/docs/build/sdk/js), [Simple game](https://www.fiber.world/docs/build/gaming/simple-game).
3b. Hosted LSP, опционально: см. туториал ниже.
4. Production: ликвидность, жизненный цикл каналов, [бэкапы](https://www.fiber.world/docs/operate/backup), ключи.

Также [Interactive tutorials](https://www.fiber.world/docs/build/interactive-tutorials) (организаторы очень рекомендуют) и [RPC reference](https://www.fiber.world/docs/api-reference).

### Туториалы-шаблоны

**L402 paywall** ([fiber-l402](https://github.com/RetricSu/fiber-l402); Express + Astro + React, `@fiber-pay/sdk`)
- Флоу: `GET` платного ресурса → `402` + `WWW-Authenticate: L402 macaroon=..., invoice=...` → клиент платит инвойс и получает preimage → повторный запрос с `Authorization: L402 <macaroon>:<preimage>` → `200`.
- Конфиг: `L402_ROOT_KEY`, `ARTICLE_PRICE_CKB`, `L402_EXPIRY_SECONDS`, `FIBER_RPC_URL`.
- Идеи для адаптации: API paywall, metered billing (за запрос или за токен), подписки (macaroon с долгим сроком), оплата AI-агентами, динамические цены.
- Есть вариант с нативным x402 в ноде: [fiber-x402-blog](https://github.com/RetricSu/fiber-x402-blog).

**Двухпользовательская игра на hold invoices** ([quake/fiber-demo/fiber-game](https://github.com/quake/fiber-demo/tree/main/fiber-game); Rust Axum + JS)
- Оба игрока ставят через hold invoice. Commit-reveal ходов, оракул определяет победителя.
- Каждый создаёт hold invoice на своей ноде с `payment_hash` соперника. Оба платят, средства залочены. Оракул отдаёт победителю preimage проигравшего, победитель делает `settle_invoice`, проигравший делает `cancel_invoice` (возврат).
- Бэкенд не делает ни одного Fiber RPC вызова, всё идёт из браузера в ноду игрока.
- Рядом лежит [fiber-escrow](https://github.com/quake/fiber-demo/tree/main/fiber-escrow): escrow на hold invoices.

**Hosted LSP** (`fiber-lsp-sdk@0.1.1`, devnet/testnet)
- `lsp.setup()` → registration proof → регистрация через бэкенд оператора (operator token **никогда не класть в клиент**) → tenant token.
- `client.openChannel({ wallet })` → ждать `ready === true` и `channelId`. Это не JIT-канал: открывать надо заранее.
- `createInvoice({ channelId, amount })` и `payInvoice({ channelId, invoice, maxFee })`. Успех означает `complete === true` плюс `status === 'Success'` у плательщика или `'Paid'` у получателя. `Received` ещё не значит оплачено.
- Проверять on-chain состояние через независимый от LSP источник CKB.

---

## Уже существующие проекты (Fiber Showcase): не повторять

Правило: только новые проекты. Ниже то, что уже есть; брать за основу как референс можно, выдавать за своё нельзя.

**Apps и demos:** Fiber Audio Player (поминутная оплата аудио), Fiber Link (типпинг), Echo (визуализация), Fiber Checkout, Fiber L402 (платное чтение), Fiber Chat, FiberQuest (ретро-игра), BlackBox (POS-терминал), EV Charging sim, Micro-payment Game (Phaser), Fiber Game (RPS на hold invoices), Fiber Escrow.

**AI и агенты:** Agent Pay, FiberAgentPay (DCA, стриминг, agent-to-agent), Fiber Pilot (MCP-агент для ликвидности), Fiber402 (x402-агент), Omniflow, PactAgent, CKB Alpha Agent.

**Dev tools:** Fiber Dashboard, Fiber Simulator, Fiber WASM Demo, Fiber Pay CLI, Fiber Studio, Fiber Agent (Bun), Fiber Demo Startup, Node Installer, SliceStream, тест-сьюты.

Демо, которые организаторы приводят как пример продукта:
- [Charge-as-You-Go (EV charging)](https://talk.nervos.org/t/charge-as-you-go-running-fiber-network-inside-an-ev-charging-scenario-fiber-network/): стриминговая оплата за кВт·ч, WASM-нода в браузере плюс Passkey, топология User → Hub → станции, комиссия Hub. Код: [fiber-charge-sim](https://github.com/HappySonnyDev/fiber-charge-sim).
- [Fiber Chat](https://github.com/chenyukang/fiber-chat): децентрализованный чат на платёжных записях Fiber.

---

## Все ссылки

**Хакатон**
- Анонс: https://talk.nervos.org/t/show-me-the-use-case-fiber-network-product-hackathon-announcement/11371
- CKBoost: https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450
- Telegram Build on CKB: https://t.me/+FpFa74ubID4xNzg0
- Hackathon docs: https://github.com/RetricSu/fiber-hackathon-docs

**CKB**
- https://docs.nervos.org/docs/ckb-fundamentals/nervos-blockchain
- https://docs.nervos.org/docs/getting-started/how-ckb-works
- https://docs.nervos.org/docs/ai-agents/ai-resource
- https://website-sooty-chi-72.vercel.app/lessons (24 урока)
- https://github.com/truthixify/learn-ckb-in-45-minutes
- CCC: https://docs.ckbccc.com/

**Fiber**
- Docs: https://www.fiber.world/docs
- Toolchain: https://www.fiber.world/docs/build/toolchain
- Interactive tutorials: https://www.fiber.world/docs/build/interactive-tutorials
- JS SDK: https://www.fiber.world/docs/build/sdk/js
- RPC: https://www.fiber.world/docs/api-reference
- Hosted LSP: https://www.fiber.world/docs/concept/liquidity/hosted-lsp
- Showcase: https://www.fiber.world/showcase
- Storybook (Pico’s Airport Journey): https://talk.nervos.org/t/fiber-storybook-explaining-fiber-through-pico-s-airport-journey/
- Нода: https://github.com/nervosnetwork/fiber
- Faucet: https://faucet.nervos.org/

**Видео воркшопов**
- https://youtu.be/-06aWaIQ04c (стартап)
- https://youtu.be/qteVuDGQbTc (CKB dev)
- https://youtu.be/e_rr0K62XxY (Fiber + Hosted LSP)
- https://youtu.be/UeVrk3Q4Zg0 (инвестируемость)

---

## Открытые вопросы
- Точные поля формы в квестах «Share your project details» и «Project submission» видны только после подключения кошелька на CKBoost.
- Регистрировалась ли команда? Без квеста Registration сабмит невозможен.
- Обновления и Q&A идут в Telegram-группе. Их стоит проверить перед финальной сдачей.
