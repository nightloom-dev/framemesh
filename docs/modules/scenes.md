# Модуль scenes

- Владелец: naezo (см. OWNERS)
- Пути: scenes/
- Контракты: docs/architecture/contracts/protocol.md (`DEMO_SCENES` в `packages/protocol/src/constants.ts`)
- Связанные ADR: нет

## Назначение

Три процедурные демо-сцены (SPEC §8.4): без внешних ассетов, без драйверов и скриптов внутри `.blend`.
Cycles CPU, denoise и adaptive sampling выключены, seed 7, кадры 1..48 (24 fps), анимация — keyframes.

## Публичный API

- Сборка (воспроизводимо, Blender 4.5.17 LTS): `blender -b --factory-startup --python scenes/build.py`
  → `scenes/{neon-fiber-crystal,architectural-loft,low-poly-cyber-rover}.blend` (по 0,1–0,2 МБ, лимит 5 МБ).
- Рендер кадра `k` (SPEC §8.1), `W H SPP` из таблицы:
  `blender -b --disable-autoexec scenes/<id>.blend --python-expr "import bpy;s=bpy.context.scene;s.render.engine='CYCLES';s.cycles.device='CPU';s.cycles.seed=7;s.cycles.samples=SPP;s.cycles.use_denoising=False;s.cycles.use_adaptive_sampling=False;s.render.resolution_x=W;s.render.resolution_y=H;s.render.resolution_percentage=100" -t 2 -o /tmp/job/f_#### -F PNG -f k`
- SSIM кадров: `blender -b --factory-startup --python scenes/ssim.py -- a.png b.png` (серые, уменьшенные до ширины эталона 128 px, окно 7×7).
- Воспроизводимость: две пересборки подряд дают пиксель-в-пиксель одинаковые кадры (сфер UV нет: у `primitive_uv_sphere_add` порядок рёбер плавает между запусками, используем ico). Штампы выключены; в PNG остаются только `tEXt cycles.ViewLayer.*` (время рендера, samples) — они различаются между запусками, пиксельные чанки совпадают.
Числа таблицы `SCENES` в `build.py` держать равными `DEMO_SCENES`.

| scene_id | res | spp | frames | кадр, с (-t 2) | SSIM k vs k+5 (1/6, 12/17, 30/35, 43/48) |
| --- | --- | --- | --- | --- | --- |
| neon-fiber-crystal | 384×216 | 12 | 48 | 1,7–2,15 | 0,44 / 0,53 / 0,46 / 0,50 |
| architectural-loft | 384×216 | 11 | 48 | 1,6–2,6 | 0,68 / 0,41 / 0,35 / 0,67 |
| low-poly-cyber-rover | 384×216 | 20 | 48 | 1,65–2,1 | 0,57 / 0,37 / 0,39 / 0,57 |

Замер — wall time всего процесса (старт Blender ~0,4 с включён), 18-ядерная машина разработчика, кадры
1, 6, 12, 17, 30, 35, 43, 48, рендеры по одному. Под нагрузкой соседних процессов время плавает (до 3–4 с и
единичные выбросы), на стенде перемерить. 640×360 при 64 spp даёт 17–80 с: разрешение выше ~400 px при
1,5–3 с на 2 потоках недостижимо.

## Превью

- Neon Fiber Crystal: тёмная студия, глянцевый пол (Voronoi + bump), кластер металлических кристаллов,
  неоновые торы-волокна (эмиссия) вращаются, камера облетает дугу ~110°.
- Architectural Loft: кирпичная стена (Brick), деревянный пол (Wave), диван, столик, лампы; камера едет
  вдоль стены, «окно» (area light) скользит, меняя тени.
- Low-Poly Cyber Rover: flat-шейдинг рельефа (Displace + Noise), ровер с неоновыми полосами и вращающимися
  колёсами едет по прямой, камера огибает его.

## Зависит от

Только Blender 4.5.17 (`bpy`, numpy из Blender для `ssim.py`).

## Заметки для воркера

Текстуры привязаны к Object-координатам (метры), иначе масштаб уезжает. `*.blend1` не коммитятся.
