# Модуль worker: раннер Blender

Часть модуля `worker` (`apps/worker/src/blender.ts`, `png.ts`, `apps/worker/Dockerfile`). SPEC §8.1, §8.2, §4.2.

## Команда (`buildBlenderArgs`, чистая функция)

`-b --disable-autoexec <сцена> --python-expr <...> -t 2 -o <каталог>/f_#### -F PNG -f +<k>`. Настройки (Cycles, CPU, seed, spp, разрешение 100%, denoise и adaptive выключены) стоят до `-f`. Выход всегда непрозрачный PNG RGB 8 бит (`file_format='PNG'`, `color_mode='RGB'`, `color_depth='8'`, формат первым): загруженная сцена с `film_transparent` и RGBA иначе дала бы кадр с альфой, который `decodePng` контракта отклоняет (ADR-0009 п. 4), а честный воркер попал бы под Circuit Breaker. Демо-сцены до правки писали RGBA с полной альфой; пиксели после правки те же (проверено), байты PNG другие. Запуск — `spawn` с массивом аргументов, без оболочки. Числа (`k`, seed 0…2³¹−1, spp, разрешение до `MAX_FRAME_PIXELS`) проверяются до сборки строки Python. `-f +k` — кадр относительно начала сцены (`frame_start + k`, как в контракте), поэтому `upload` с любым стартом рендерит нужный кадр; файл вывода — единственный `f_*.png` в каталоге джоба (ноль или больше одного — ошибка). `use_file_extension=True` стоит в выражении: загруженная сцена с выключенной опцией иначе пишет `f_NNNN` без `.png`.

## Процесс

- Свой process group (`detached`), по таймауту (60 с) и по `abort` — `kill(-pid, SIGKILL)`; промис отклоняется сразу, каталог удаляется, когда процесс действительно завершился.
- Ошибки короткие и без путей: `exited with code N`, `no single output frame`, `not a valid PNG`, `wrong size`, `timed out`.
- Выход пишется в `/tmp/job/<job_id>-<случайный>/` (`mkdtemp`; корень проверяется через `lstat`: настоящий каталог текущего пользователя, режим принудительно 0700, symlink — ошибка; сбой создания корня или каталога — короткое `cannot create the job directory` без пути); `job_id` проверяется по `[A-Za-z0-9_-]{1,64}`, сцена — по `DEMO_SCENES` или `upload` до любого пути; имя сцены берётся из списка, не из запроса. Каталог удаляется после чтения кадра и при ошибке.
- Сцена `upload`: `GET <coordinator>/api/jobs/<id>/scene` с `Bearer` (редирект — ошибка) в `scene.blend` каталога джоба, предел 25 МБ (SPEC §8.3) по `content-length` и по потоку.
- PNG отдаётся без метаданных: остаются только `IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND`; пиксели те же (тест сравнивает `decodePng` обоих).

## Для эталона и тайла (задача coordinator)

Рендер эталона и тайла должен совпасть с рендером воркера по всему, кроме разрешения, spp и области. Общее выражение: `import bpy;s=bpy.context.scene;c=s.cycles;s.render.engine='CYCLES';c.device='CPU';c.seed=S;c.use_animated_seed=False;c.samples=N;c.use_denoising=False;c.use_adaptive_sampling=False;s.render.resolution_x=W;s.render.resolution_y=H;s.render.resolution_percentage=100;s.render.use_border=False;s.render.use_file_extension=True;i=s.render.image_settings;i.file_format='PNG';i.color_mode='RGB';i.color_depth='8'`; флаги `-b --disable-autoexec <сцена> --python-expr <...> -t 2 -o <префикс>_#### -F PNG -f +<k>`. Для кадра `use_border=False` (для тайла — `use_border` и `use_crop_to_border`, см. `scenes.md`). Seed обязан лежать в 0…2^31−1: иначе воркер отвечает `frame_error` (`bad seed`).

## Песочница

Здесь: окружение Blender — явный список `PATH`, `HOME`=`TMPDIR`=каталог джоба, `LANG`; токен воркера и адрес ноды в него не попадают; `cwd` — каталог джоба. За контейнером (compose в `infra/` не менялся): read-only корень и tmpfs `/tmp`, лимиты памяти и CPU, нет выхода в интернет, пользователь без root (в Dockerfile `USER worker`, uid 10001), healthcheck. Blender в Dockerfile — архив blender.org, sha256 закреплён; образ на этой машине не собирался.

## Проверено вживую (Blender 4.5.17, ноутбук разработчика под нагрузкой)

Кадр k=12 в размере и spp из `DEMO_SCENES`, один процесс за раз: neon 3,3 с, loft 4,2 с, rover 4,7 с (процесс целиком). Тот же seed дважды — те же байты у всех трёх. `verifyFrame` против эталона 128×72, 16 spp + denoise: PASS, SSIM 0,88 / 0,92 / 0,94. Тайл взят кропом самого кадра (рендер border-тайла — задача coordinator). Тесты `blender.live.test.ts` и `blender.opaque.live.test.ts` (сцена с прозрачной плёнкой, RGBA 8 и 16 бит → RGB 8 бит, только IHDR/IDAT/IEND) пропускаются без `BLENDER_BIN`.

Вход для одного рендера (эталон, тайл) поверх этого раннера: [worker-render-cli.md](worker-render-cli.md).

## Проба Blender 4.5.17 (framemesh-f9q.8)

Повторить: `BLENDER_BIN=<blender> node apps/worker/src/blender.probe.ts [номера разделов]` (не тест, не в verify; код выхода 1, если не прошла проверка да/нет). Ноутбук под нагрузкой, каждое число — один прогон: при повторе время (b) и (c) менялось на десятки процентов, порядок c < b < a сохраняется.

- **Команда** та же, что у `buildBlenderArgs`: `-b --disable-autoexec <сцена> --python-expr <...> -t 2 -o <префикс>_#### -F PNG -f +<k>`, порядок важен. Отличия от SPEC §8.1: (1) `-f <k>` без плюса — абсолютный кадр (`-f 12` пишет `f_0012`, `-f +12` при старте 1 — `f_0013`), поэтому `+k`; (2) всё после `-f` Blender выполняет уже после рендера (SPEC это и требует: настройки до `-f`): `-f` перед выражением даёт размер сцены 384×216 вместо запрошенного; `-o`/`-F` после `-f` тоже поздно (файл уходит в `/tmp/NNNN.png`); (3) SPEC для тайла называет `use_crop_to_border`, `border_*`, но не сдвиг на 0,5 px (см. `scenes.md`).
- **Скрипты в .blend** (`--disable-autoexec`): текстовый блок с `use_module` и драйвер с выражением, пишущим файл-маркер, — маркеры НЕ созданы; в контроле `--enable-autoexec` оба созданы (файл способен сработать). Побочно: Blender пишет `restricted access disallows name '__import__'` для драйвера.
- **seed/spp/размер** с командной строки действуют: 128×72 и 200×50 вышли такими же; seed 7 дважды — байты равны (после `stripPng`); seed 8 и 8 spp вместо 4 — другие байты. Сырые файлы Blender при том же seed различаются (в них `tEXt` со временем рендера).
- **Чанки PNG.** Blender пишет `IHDR eXIf oFFs pHYs tEXt×4 IDAT×3 IEND`; рендерер отдаёт `IHDR IDAT×3 IEND`: `eXIf`, `oFFs`, `pHYs`, `tEXt` сняты, `tIME` Blender не добавляет.
- **Время процесса целиком** (первый запуск / медиана трёх повторных): пустой запуск без сцены 0,43 / 0,45 с; загрузка сцены без рендера 0,45–0,46 / 0,43–0,49 с; кадр k=12 в настройках `DEMO_SCENES` (384×216): neon 12 spp 3,5 / 3,9 с, loft 11 spp 3,8 / 4,0 с, rover 20 spp 3,4 / 3,7 с. Холодного кэша ФС не сбрасывали (нужен root): «первый» запуск почти не отличается; на кадре доминирует рендер, не старт.
- **Эталон + тайл на кадр** (neon, 6 кадров; эталон 128×72, 16 spp, denoise; тайл 64×64 в (160,100) через border, полное разрешение, 12 spp, seed 7): (a) процесс на рендер, 12 запусков — 17,3 с; (b) процесс на кадр, оба рендера в одном `--python-expr` — 15,6 с (−10%); (c) один процесс, 12 рендеров из файла `--python <файл>` — 9,7 с (−44%). Байты всех 12 картинок у (b) и (c) равны (a).
- **Ловушки** одного процесса: настройки хранятся в сцене и переживают рендер, поэтому каждый рендер заново задаёт seed, spp, denoise, разрешение и `use_border` (оставленный `use_border` дал 21×21 вместо 128×72 при следующем рендере); `write_still` пишет в `render.filepath` как есть: путь без `####` и без расширения, `.png` Blender добавит сам; кадр — `s.frame_set(s.frame_start + k)` (аналог `-f +k`); `bpy.ops.render.render` возвращает управление после записи файла, ошибка внутри скрипта не меняет код выхода (проверять наличие и размер файлов; флаг `--python-exit-code N` делает код ненулевым).
