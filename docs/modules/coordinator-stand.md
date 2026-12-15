# coordinator — локальный стенд (framemesh-920.46)

Стык Studio (`apps/web`) и настоящего coordinator на ноутбуке: без монет, без docker, всё на 127.0.0.1.

```
BLENDER_BIN=<путь к blender> FFMPEG_BIN=/usr/bin/ffmpeg node apps/coordinator/scripts/dev-stand.ts
```

Печатает адреса coordinator и Studio; SIGINT/SIGTERM (в том числе во время запуска) или падение стенда или любого процесса гасит все процессы и удаляет временный каталог; упавший сам процесс логируется (имя, статус), код выхода 1. Готовность — точная строка процесса, не дольше 60 с; выход любого процесса во время запуска сразу валит запуск. Тесты запуска и командной строки идут с подставными детьми (`test/stand-in.ts`, `entries`, `DEV_STAND_ENTRIES`).
`--no-web` — без Studio. Порты свободные и высокие (список занятых на машине исключён в `freePort`).

Что поднимается:
- пять JSON-RPC серверов нод Fiber (`serveFnn` из `@framemesh/fnn/fixtures`) поверх одного `FakeFnn`: каналы
  artist→hub и hub→w1..w3, платёж сразу проходит (`autoSettle`), хаб берёт 1 %;
- настоящий `src/main.ts` с `NETWORK_JSON`, `REPLAY_DIR` и `UPLOAD_DIR` во временном каталоге (он удаляется при
  остановке); кнопка «Upload custom .blend» Studio (поля `blend` и `frames`) работает против этого стенда;
- три процесса `apps/worker/src/main.ts` с настоящим Blender;
- Studio: `vite` из `apps/web`, прокси `/api` и `/ws` на coordinator через `COORDINATOR_URL`.

Из кода: `startStand({ workers, web, env, log })` возвращает адреса, `fake`, `pids` и `stop()`.
Ошибка раннего выхода дочернего процесса несёт строку ошибки из его вывода (нет такой — последнюю строку); если порт занят (EADDRINUSE), coordinator и Studio запускаются ещё раз, один раз, на новом порту.
Режим обманщика: `POST /api/demo/rogue {worker, mode}` (по умолчанию w2); кнопки Studio бьют туда же.

Проверки: `apps/coordinator/test/dev-stand.test.ts` (без Blender: узлы, coordinator, `/api/health`, нет детей после
`stop`; с `BLENDER_BIN`: джоб из 3 кадров до `done`, `output.zip`).

Настоящие ноды: с пятью `FNN_*_RPC` и `NETWORK_JSON` стенд работает с ними (только Pudge; без монет подменный) — [coordinator-live.md](coordinator-live.md). `startStand` возвращает ещё `network` (`simulated: true` у подменной сети), `fake` — только в подменном режиме.

Маршрут обманщика и `ROGUE_ROUTE`: см. [coordinator-http.md](coordinator-http.md).
