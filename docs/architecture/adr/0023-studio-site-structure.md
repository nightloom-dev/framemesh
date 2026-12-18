# ADR-0023: Структура сайта по макету Studio

- Статус: accepted (заменяет маршруты и оболочку ADR-0021, остальное ADR-0021 в силе)
- Дата: 2026-12-18; naezo (web); решение человека naezo 18.12 15:30Z — макет «FrameMesh Studio»
  (копия в `.longhaul/tmp/mockup/`, не в git)

## Контекст

Макет: одна шапка с вкладками вместо лендинга и девяти страниц `/app/*`; новый рендер, рендер и запись —
один экран Studio в три колонки. Дизайн-систему не трогаем (роли `styles.css`), берём структуру и тексты.
Заглушки макета заменяем тем, что умеет продукт; чего нет — не рисуем. Coordinator и контракт не меняем.

## Решение

| Путь | Экран |
| --- | --- |
| `/studio` | Studio: новый рендер |
| `/studio/:id` | Studio: рендер (Live) |
| `/recording[/:run]` (`?speed=`) | Studio на записи (`/replay/*` — файлы записи в Caddy) |
| `/renders`, `/network`, `/addon`, `/guide` | Renders, Fleet & Network, Add-on, Guide |

- `location.replace`: `/`, `/app`, `/app/new` → `/studio`; `/app/renders/:id`, `/?job=<id>` →
  `/studio/<id>` (плохой id → `/renders`); `/app/replay…`, `/?mode=replay…` → `/recording…`;
  `/app/renders|network|addon` → `/renders|network|addon`. Неизвестный путь — Not found в шапке.
- Уходят: лендинг, Overview, страница New render, `SiteHeader`, блок аккаунта, полоса сети на рендере.
- Шапка: вкладки Studio (ведёт на последний экран Studio вкладки браузера), Renders, Fleet & Network,
  Add-on; чип Channel (баланс Artist; поповер — стороны канала, ёмкость, комиссия Hub из `fee_ppm`, node
  id, funding tx; без Top up / Close); значок сети или «Recording» с выходом; Guide со счётчиком шагов.
- Studio от 1180 px — три колонки (240 / центр / 320), уже — стопкой. Слева: новый рендер (сцены,
  `.blend`, настройки только чтением, «Render over Fiber», запись) или рендер (сводка, Pause / Resume /
  Cancel, New render; в записи — Play again, скорость, выход). Центр: строка рендера, баннер CB, крупный
  кадр, сетка с фильтром по состоянию и воркеру (клиент), ZIP / MP4 / Anchor. Справа: Inspector, Log,
  Workers (кадры и заработок по воркеру; Chaos test — три режима протокола, только Live).
- `JobSessionProvider` монтирует Studio с рендером или записью; уход на вкладку закрывает сессию, кэш
  `checkStore` остаётся. `NetworkProvider` выключен на `/recording*` (AC-26).
- ID рендера — `job_id` (коротко в заголовке), без порядковых `#N`: списка на сервере нет.
- Renders — одна таблица рендеров браузера и записей: Status, Frames, Paid, Lost (провалы CB × цена),
  Receipt on L1 (tx или Anchor), Started, ZIP; фильтры All / Complete / Paused / Breaker trips.
- Fleet & Network — только данные `/api/network`: воркеры, каналы, схема Artist → Hub → W, пиры Hub. Без
  Stake, Benchmark, Reputation и «Run a worker» — этих данных и CLI нет.
- Guide: 5 шагов (R-13, отметки руками), как читать экраны, §11, метрики записи, «Why only Fiber» — USD
  только здесь (решение человека; в остальном UI только CKB, R-12). Add-on: настоящий файл и адрес стенда,
  превью панели по настоящему add-on.
- `data-testid` оставшихся элементов сохраняются; e2e меняет адреса и шаги.

## Последствия

- Новых инвариантов и зависимостей нет; INV-14 в силе. A-13 в силе.
- `ACCEPTANCE.md`: AC-23, AC-24, AC-26, AC-29, AC-33 — новые адреса и экраны.
- `web-site.md`, `web.md` — по задачам вехи M4. Деплой стенда — у соседа (unwinned).
