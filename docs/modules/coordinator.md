# coordinator — ядро (framemesh-920.17)

`apps/coordinator` (`@framemesh/coordinator`): чистая логика без сети и таймеров. Экспорт:
`createCoordinator(ports, opts)` и типы портов. HTTP/WS, платёжный агент, эталоны, CB, Replay, L1 оборачивают ядро.

Сетевая оболочка (HTTP, сокеты, blob, точка входа) — в [coordinator-http.md](coordinator-http.md).

## API ядра

`submit(spec)`, `info(id)`, `pause/resume/cancel(id)` → `{ok, value}` или `{ok:false, error: not_found|bad_state}`,
`workerConnected/Disconnected(w)`, `onWorkerMessage(w, msg)` (`frame_ready`, `frame_error`; `hello` проверяет
оболочка), `subscribe(id, fn)` (вся история, затем живые события по порядку; возвращает отписку),
`history(id)`, `publish(id, event)` (события не из ядра, например `balances`), `attempt(id, payment_hash)` и
`latestAttempt(id, k)` → `{payment_hash, k, worker, paid, verdict?}` (для HTTP: refs только после оплаты, blob
конкретной попытки). `submit` бросает на `frames` не целом или < 1.

## Порты (реализуют следующие задачи)

| Порт | Что | Кто |
| --- | --- | --- |
| `clock.now()` | `ts` событий | оболочка |
| `workers.send(w, msg)` | `assign`, `cancel` | WS `/ws/worker` (920.19) |
| `payments.check(draft)` | SPEC §4.4 п.1: разбор и проверка инвойса, отдаёт `payment_hash`; `ok:false` = `INVOICE_FAIL` | artist-agent (920.20), см. [coordinator-payments.md](coordinator-payments.md) |
| `payments.pay(attempt)` | ОДНА попытка `send_payment` + опрос, без повтора; `ok:false` = сбой маршрута. Повтор (один) решает ядро | artist-agent |
| `payments.verify(attempt, preimage)` | `verifyFrame`; бросил = баг эталона, кадр в очередь без бана; `HASH_MISMATCH` — тоже наш баг | artist-agent + эталоны (920.21) |
| `references.prepare(job, k)` | ядро ждёт его до `assign`; reject = кадр в очередь, не отправлен. Должен быть идемпотентным по (job, k): вызовы могут перекрываться (disconnect во время подготовки и повторная выдача) и повторяться (после Pause) — это забота задачи эталонов | 920.21 |
| `log` | сбои фоновых задач | оболочка |

## Состояния

Джоб: `queued → running ⇄ paused`; из `running|paused` — `done` (все кадры PASS), `failed` (все 3 воркера забанены или исключены),
`cancelled`; из `queued` — `cancelled`. Один live-джоб (running или paused держит блокировку); очередь FIFO,
`position` с 1, `eta_s = ceil(кадров впереди * est_frame_s / число подключённых воркеров)`; `job_state queued` шлётся
при смене позиции.

Кадр: `pending → assigned → encrypted → paid → verified`. Попытка = `{payment_hash, nonce, aad, invoice, ...}`,
создаётся на `frame_ready` после `check`; кадр хранит все попытки. Не-PASS или сбой → `pending`.

События: `job_state running` (или `queued`), на кадр `frame_assigned, frame_encrypted, frame_paid, frame_verified`,
в конце `job_state done`, затем `job_done`. FAIL: после `frame_verified` идёт `circuit_breaker`
(`loss = price + fee`; `INVOICE_FAIL` — 0, без `frame_verified`).

## Решения там, где спецификация молчит (для лида)

- Воркер держит один кадр от выдачи до вердикта (§4.6 п.2 в строгом виде); других лимитов нет. Слот занят сразу,
  `frame_assigned` и `assign` уходят после `references.prepare`.
- Pause: нет новых выдач (кадр, чья подготовка закончилась уже на паузе, не отправляется: слот свободен, перевыдача на `resume`, в счёт перевыдач не идёт) и новых платежей; платёж и проверка в полёте доходят до вердикта; кадр, пришедший
  `frame_ready` на паузе, и повтор оплаты ждут `resume`. Попытка оплачивается не более одного раза.
- Cancel: `cancel` каждому воркеру с отправленным кадром этого джоба, блокировка снимается сразу, но воркер с
  кадром в оплате или проверке занят до вердикта (деньги ушли; PASS остаётся). Платёж для отменённого джоба не начинается.
- Платёж: одна неудача — один повтор (при паузе ждёт `resume`), вторая — кадр в очередь без бана, всё в лог
  (джоб, кадр, hash, без preimage).
- Disconnect воркера с кадром до `frame_ready`/проверки инвойса: кадр в очередь, без бана; кадр в оплате/проверке
  остаётся за воркером до вердикта. Устаревший ответ `check` после ухода воркера отбрасывается. `frame_error`: кадр
  в очередь, без бана; считается как вина воркера (ниже). `frame_ready`/`frame_error` до отправки `assign` игнорируются.
- Перевыдачи не по вине воркера (сбой маршрута, сбой подготовки, `HASH_MISMATCH`, verify бросил)
  считаются по кадру, бан не считается; `MAX_REQUEUES = 3` (допущение лида) — на третьей джоб `failed`, причина в логе, воркерам кадров джоба уходит `cancel`, блокировка снимается; воркер в оплате освобождается, когда платёж закончился (при сбое — без повтора).
- Вина воркера (`frame_error`, в том числе от оболочки за `frame_ready` без blob; отключение с кадром на руках)
  считается на воркера в джобе (`faults`), в лимит кадра не идёт. `MAX_WORKER_FAULTS = 3`: третья вина — воркер
  исключён из джоба до конца (`excluded`; не бан, без `circuit_breaker`, одна строка в логе; в следующем джобе
  снова работает). Кадр после вины не возвращается тому же воркеру, пока другой подключённый, не забаненный, не
  исключённый воркер свободен прямо сейчас (иначе возвращается: границу даёт счётчик вин). Все забанены или исключены → `failed`; джоб, где все падают,
  кончается за 3 × 3 = 9 выдач.
- Потеря в `circuit_breaker` = цена + реально уплаченная комиссия; воркер с «оплачен, не проверен» кадром не получает
  нового до вердикта (слот занят до него).
- Известный предел: воркер, не закрывающий платёж (hold-инвойс), держит слот и кадр до истечения платежа в сети;
  джоб ждёт, деньги не теряются; слот занят до истечения платежа и для следующих джобов. Бан за простой потребовал бы новой причины CB в контракте — не делаем.
- `HASH_MISMATCH` (A-1) не причина CB: `frame_verified` с этим вердиктом, лог, кадр в очередь, без бана и
  `circuit_breaker`.
- CB: FAIL/`INVOICE_FAIL` — бан до конца джоба, кадр в очередь (новый тайл даёт `references.prepare`), все 3
  забанены → `failed`.
- `seed_k = seed + k`; `spp`, `res`, `seed`, `job_id` задаёт вызывающий. `job_state running` без `position`/`eta_s`;
  завершённый джоб остаётся в памяти (история для Replay).

Эталоны и тайлы (`references`): [coordinator-refs.md](coordinator-refs.md).
