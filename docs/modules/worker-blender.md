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

Рендер эталона и тайла должен совпасть с рендером воркера по всему, кроме разрешения, spp и области. Общее выражение: `import bpy;s=bpy.context.scene;c=s.cycles;s.render.engine='CYCLES';c.device='CPU';c.seed=S;c.use_animated_seed=False;c.samples=N;c.use_denoising=False;c.use_adaptive_sampling=False;s.render.resolution_x=W;s.render.resolution_y=H;s.render.resolution_percentage=100;s.render.use_border=False;s.render.use_file_extension=True;f=lambda o,n,v:hasattr(o,n) and setattr(o,n,v);f(s.render,'use_stamp',False);f(c,'time_limit',0);f(s.render,'use_compositing',False);f(s.render,'use_sequencer',False);i=s.render.image_settings;i.file_format='PNG';i.color_mode='RGB';i.color_depth='8'`; флаги `-b --disable-autoexec <сцена> --python-expr <...> -t 2 -o <префикс>_#### -F PNG -f +<k>`. Для кадра `use_border=False` (для тайла — `use_border` и `use_crop_to_border`, см. `scenes.md`). Seed обязан лежать в 0…2^31−1: иначе воркер отвечает `frame_error` (`bad seed`).

## Настройки загруженной сцены, которые выражение выключает (framemesh-hez.22)

Эталон и тайл идут через `render-cli.ts` → `renderFile` → тот же `buildBlenderArgs`, поэтому выражение общее для воркера, эталона и тайла. Принудительно (каждое через `hasattr`: на другом движке или сборке атрибута может не быть, исключения нет): `render.use_stamp=False` (штамп вшит в пиксели и несёт время рендера: тайл расходился с тем же окном кадра до 126, без штампа 2), `cycles.time_limit=0` (иначе число сэмплов зависит от скорости машины), `render.use_compositing=False` и `render.use_sequencer=False`.

**Ограничение:** загруженные сцены рендерятся без композитора и секвенсора (решение лида): узлы в пикселях ведут себя по-разному на эталоне 128 px, кадре и тайле. Проверено вживую (`blender.honest.live.test.ts`, кадр 192×192, эталон 128, тайл 64 из border): штамп включён — до правки SSIM_FAIL (ssim 0,57), после PASS; узел Translate (30, 20 px) + секвенсор — до SSIM_FAIL (0,65), после PASS (0,994). Хэши демо-кадров не изменились.

## Песочница

Здесь: окружение Blender — явный список `PATH`, `HOME`=`TMPDIR`=каталог джоба, `LANG`; токен воркера и адрес ноды в него не попадают; `cwd` — каталог джоба. За контейнером (compose в `infra/` не менялся): read-only корень и tmpfs `/tmp`, лимиты памяти и CPU, нет выхода в интернет, пользователь без root (в Dockerfile `USER worker`, uid 10001), healthcheck. Blender в Dockerfile — архив blender.org, sha256 закреплён; образ на этой машине не собирался.

## Проверено вживую (Blender 4.5.17, ноутбук разработчика под нагрузкой)

Кадр k=12 в размере и spp из `DEMO_SCENES`, один процесс за раз: neon 3,3 с, loft 4,2 с, rover 4,7 с (процесс целиком). Тот же seed дважды — те же байты у всех трёх. `verifyFrame` против эталона 128×72, 16 spp + denoise: PASS, SSIM 0,88 / 0,92 / 0,94. Тайл взят кропом самого кадра (рендер border-тайла — задача coordinator). Тесты `blender.live.test.ts` и `blender.opaque.live.test.ts` (сцена с прозрачной плёнкой, RGBA 8 и 16 бит → RGB 8 бит, только IHDR/IDAT/IEND) пропускаются без `BLENDER_BIN`.

Вход для одного рендера (эталон, тайл) поверх этого раннера: [worker-render-cli.md](worker-render-cli.md).

## Проба Blender 4.5.17 (framemesh-f9q.8)

Повторить: `BLENDER_BIN=<blender> node apps/worker/src/blender.probe.ts [номера разделов]` (не тест, не в verify). Ноутбук под нагрузкой, каждое число — один прогон.

- **Команда** та же, что у `buildBlenderArgs`, порядок важен. Отличия от SPEC §8.1: `-f <k>` без плюса — абсолютный кадр, поэтому `+k`; всё после `-f` Blender выполняет уже после рендера (настройки, `-o`, `-F` — только до `-f`); для тайла SPEC не называет сдвиг на 0,5 px (см. `scenes.md`).
- **Скрипты в .blend** (`--disable-autoexec`): текстовый блок с `use_module` и драйвер с выражением маркеры НЕ создают; в контроле `--enable-autoexec` создают.
- **seed/spp/размер** с командной строки действуют; тот же seed — те же байты (после `stripPng`).
- **Чанки PNG.** Blender пишет `IHDR eXIf oFFs pHYs tEXt×4 IDAT×3 IEND`; рендерер отдаёт `IHDR IDAT×3 IEND`.
- **Время процесса** (кадр k=12, `DEMO_SCENES`): 3,4–4,0 с, на кадре доминирует рендер, не старт (пустой запуск 0,45 с). Эталон + тайл на кадр (neon, 6 кадров): процесс на рендер 17,3 с; оба рендера в одном `--python-expr` 15,6 с; один процесс, 12 рендеров из `--python <файл>` 9,7 с (−44%), байты те же.
- **Ловушки** одного процесса: настройки переживают рендер, каждый рендер задаёт seed, spp, denoise, разрешение и `use_border` заново; `write_still` пишет в `render.filepath` как есть; кадр — `s.frame_set(s.frame_start + k)`; ошибка в скрипте не меняет код выхода (проверять файлы или `--python-exit-code N`).
