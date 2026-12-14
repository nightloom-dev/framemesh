# Модуль worker: раннер Blender

Часть модуля `worker` (`apps/worker/src/blender.ts`, `png.ts`, `apps/worker/Dockerfile`). SPEC §8.1, §8.2, §4.2.

## Команда (`buildBlenderArgs`, чистая функция)

`-b --disable-autoexec <сцена> --python-exit-code 1 --python-expr <...> -t 2 -o <каталог>/f_#### -F PNG -f +<k>`. Настройки (Cycles, CPU, seed, spp, разрешение 100%, denoise и adaptive выключены) стоят до `-f`. Выход всегда непрозрачный PNG RGB 8 бит (`file_format='PNG'`, `color_mode='RGB'`, `color_depth='8'`, формат первым): загруженная сцена с `film_transparent` и RGBA иначе дала бы кадр с альфой, который `decodePng` контракта отклоняет (ADR-0009 п. 4), а честный воркер попал бы под Circuit Breaker. Демо-сцены до правки писали RGBA с полной альфой; пиксели после правки те же (проверено), байты PNG другие. Запуск — `spawn` с массивом аргументов, без оболочки. Числа (`k`, seed 0…2³¹−1, spp, разрешение до `MAX_FRAME_PIXELS`) проверяются до сборки строки Python. `-f +k` — кадр относительно начала сцены (`frame_start + k`, как в контракте), поэтому `upload` с любым стартом рендерит нужный кадр; файл вывода — единственный `f_*.png` в каталоге джоба (ноль или больше одного — ошибка). `use_file_extension=True` стоит в выражении: загруженная сцена с выключенной опцией иначе пишет `f_NNNN` без `.png`.

## Процесс

- Свой process group (`detached`), по таймауту (60 с) и по `abort` — `kill(-pid, SIGKILL)`; промис отклоняется сразу, каталог удаляется, когда процесс действительно завершился.
- Ошибки короткие и без путей: `exited with code N`, `no single output frame`, `not a valid PNG`, `wrong size`, `timed out`.
- Выход пишется в `/tmp/job/<job_id>-<случайный>/` (`mkdtemp`; корень проверяется через `lstat`: настоящий каталог текущего пользователя, режим принудительно 0700, symlink — ошибка; сбой создания корня или каталога — короткое `cannot create the job directory` без пути); `job_id` проверяется по `[A-Za-z0-9_-]{1,64}`, сцена — по `DEMO_SCENES` или `upload` до любого пути; имя сцены берётся из списка, не из запроса. Каталог удаляется после чтения кадра и при ошибке.
- Сцена `upload`: `GET <coordinator>/api/jobs/<id>/scene` с `Bearer` (редирект — ошибка) в `scene.blend` каталога джоба, предел 25 МБ (SPEC §8.3) по `content-length` и по потоку.
- PNG отдаётся без метаданных: остаются только `IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND`; пиксели те же (тест сравнивает `decodePng` обоих).

## Для эталона и тайла (задача coordinator)

Рендер эталона и тайла должен совпасть с рендером воркера по всему, кроме разрешения, spp и области. Общее выражение — `buildBlenderArgs` в `apps/worker/src/blender.ts`, копировать его строку целиком, не по памяти. Порядок: `import bpy;s=bpy.context.scene;c=s.cycles`; удаление всех драйверов сцены и всех её F-кривых, кроме управления цветом (в действии сцены, NLA-дорожках с вложенными meta-полосами, всех слотах); `s.render.engine='CYCLES';c.device='CPU';c.seed=S;c.use_animated_seed=False;c.samples=N;c.use_denoising=False;c.use_adaptive_sampling=False;s.render.resolution_x=W;s.render.resolution_y=H;s.render.resolution_percentage=100;s.render.use_border=False;s.render.use_file_extension=True`; принудительные `use_stamp`, `time_limit=0`, `use_compositing`, `use_sequencer`, `use_freestyle`, `use_multiview`, `use_layer_samples='IGNORE'` через `f=lambda o,n,v:hasattr(o,n) and setattr(o,n,v)`; `i=s.render.image_settings;i.file_format='PNG';i.color_mode='RGB';i.color_depth='8'`; флаги `-b --disable-autoexec <сцена> --python-exit-code 1 --python-expr <...> -t 2 -o <префикс>_#### -F PNG -f +<k>`. Для кадра `use_border=False` (для тайла — `use_border` и `use_crop_to_border`, см. `scenes.md`). Seed обязан лежать в 0…2^31−1: иначе воркер отвечает `frame_error` (`bad seed`).

## Настройки загруженной сцены, которые выражение выключает (framemesh-hez.22, hez.24)

Эталон и тайл идут через `render-cli.ts` → `renderFile` → тот же `buildBlenderArgs`: выражение общее для воркера, эталона и тайла. Принудительно (каждое через `hasattr`: на другом движке или сборке атрибута может не быть, исключения нет): `render.use_stamp=False` (штамп вшит в пиксели и несёт время рендера), `cycles.time_limit=0` (иначе число сэмплов зависит от скорости машины), `render.use_compositing=False`, `render.use_sequencer=False`, `render.use_freestyle=False` (линии в пикселях), `render.use_multiview=False` (отдельные файлы видов: «no single output frame»), `cycles.use_layer_samples='IGNORE'` (иначе `view_layer.samples` молча подменяет spp).

**Анимация и драйверы.** Ключ или драйвер на сцене возвращают значение при рендере (простые драйверы обходят `--disable-autoexec`). Список запрещённых путей не бывает полным (`view_layers[..].depsgraph.scene.render.x` и `["cycles"]["seed"]` достают те же настройки), поэтому до установки настроек выражение удаляет **все** драйверы сцены и все её F-кривые, кроме кривых управления цветом (`view_settings.*`, `display_settings.*`): кривая зависит только от номера кадра, а переменная драйвера может читать настройку, разную у кадра и тайла (`render.use_border`). Обход: действие сцены, действия всех NLA-полос (meta-полосы вложены, обход рекурсивный), все слоты действия (`layers → strips → channelbags`). Следствие: анимация, лежащая на самой сцене (настройки render и Cycles, пользовательские свойства сцены), не проигрывается, значения остаются такими, какими файл загрузился на сохранённом кадре; ключи управления цветом остаются; анимация объектов, камер, материалов, мира и других блоков данных не тронута, кроме действия, общего у сцены и другого блока: у него снимаются кривые всех слотов. Ограничение: драйвер на другом блоке данных (например, на мире) может читать `render.use_border` и разойтись между кадром и тайлом, выражение этого не закрывает.

**`--python-exit-code 1`** стоит до `--python-expr`: ошибка в выражении роняет рендер (`blender exited with code 1`), а не рендерит с половиной настроек. `hasattr`-защита пропускает переименованный атрибут молча (при новой версии Blender это нужно проверить отдельно).

**Ограничение:** загруженные сцены рендерятся без композитора и секвенсора (решение лида): узлы в пикселях ведут себя по-разному на эталоне 128 px, кадре и тайле. Живой тест `blender.honest.live.test.ts` (кадр 192×192, эталон 128, тайл 64 из border) сравнивает байты кадра, эталона и тайла с контрольной сценой для каждого случая (штамп, лимит времени, композитор, текстовая дорожка секвенсора, ключи и драйвер, freestyle, multiview, layer samples). До правок: штамп — SSIM_FAIL 0,57; композитор (узел Translate 30, 20 px) один — SSIM_FAIL 0,65. Хэши демо-кадров не менялись.

## Песочница

Здесь: окружение Blender — явный список `PATH`, `HOME`=`TMPDIR`=каталог джоба, `LANG`; токен воркера и адрес ноды в него не попадают; `cwd` — каталог джоба. За контейнером (compose в `infra/` не менялся): read-only корень и tmpfs `/tmp`, лимиты памяти и CPU, нет выхода в интернет, пользователь без root (в Dockerfile `USER worker`, uid 10001), healthcheck. Blender в Dockerfile — архив blender.org, sha256 закреплён; образ на этой машине не собирался.

## Проверено вживую (Blender 4.5.17, ноутбук разработчика под нагрузкой)

Кадр k=12 в размере и spp из `DEMO_SCENES`, один процесс за раз: neon 3,3 с, loft 4,2 с, rover 4,7 с (процесс целиком). Тот же seed дважды — те же байты у всех трёх. `verifyFrame` против эталона 128×72, 16 spp + denoise: PASS, SSIM 0,88 / 0,92 / 0,94. Тайл взят кропом самого кадра (рендер border-тайла — задача coordinator). Тесты `blender.live.test.ts` и `blender.opaque.live.test.ts` (сцена с прозрачной плёнкой, RGBA 8 и 16 бит → RGB 8 бит, только IHDR/IDAT/IEND) пропускаются без `BLENDER_BIN`.

Вход для одного рендера (эталон, тайл) поверх этого раннера: [worker-render-cli.md](worker-render-cli.md).

## Проба Blender 4.5.17

Замеры, порядок аргументов, чанки PNG, ловушки одного процесса: [worker-blender-probe.md](worker-blender-probe.md). Сырые PNG Blender при одном seed различаются (`tEXt` несёт время рендера): тождество байтов только после `stripPng`.
