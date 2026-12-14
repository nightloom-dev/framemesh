# Контракт `@framemesh/protocol` v0

ADR-0005, ADR-0009, ADR-0015. Владелец — naezo; правка экспортов — ADR naezo + approve unwinned. Типы проводов —
`packages/protocol/src/types.ts`, константы — `src/constants.ts` (они и есть контракт; здесь — сводка).

## Форматы (SPEC §4.7)

| Что | Формат |
| --- | --- |
| `key` = `preimage`, `payment_hash`, `nonce`, `node_id`, `tx_hash`, `channel_id` | `Hex`: `0x` + нижний регистр |
| цены, балансы, комиссии | `Shannons`: целое JSON-число |
| `job_id` | `[A-Za-z0-9_-]{1,64}` |
| `k` | индекс кадра в джобе с 0; кадр Blender = `frame_start` сцены + `k` |
| `aad` | UTF-8 `<job_id>:<k>:<worker_node_id>`, `k` десятичное |
| `description` инвойса | `<job_id>:<k>` |
| blob `PUT/GET /api/frames/:job/:k` | `ct‖tag`, `application/octet-stream`, длина = PNG + 16 |
| попытка кадра | `GET /api/frames/:job/:k?h=<payment_hash>` и `GET /api/jobs/:id/refs/:k?h=<payment_hash>` — blob и refs именно этой попытки (после CB кадр переназначается); без `h` — последняя попытка |
| токен воркера | WS — поле `token` в `hello`; HTTP — `Authorization: Bearer <token>` |
| WS | текстовые JSON-кадры, поле `type`; события джоба — ещё `ts` (мс с эпохи) |
| `assign.price` | необязательное: сумма инвойса кадра (`Shannons`); coordinator шлёт всегда, без поля воркер берёт свою настройку |
| `frame_ready.render_ms`, `encrypt_ms` | необязательные: замеры воркера, мс (конечные числа ≥ 0) — идут в `FrameMetrics`; нет поля — в записи 0 («нет замера») |
| `POST /api/jobs` multipart | `blend` (файл), `frames`, `price` и необязательные `width`, `height`, `spp` (умолчания coordinator 384×216, 16 spp) |
| `NetworkInfo.simulated` | необязательное: `true` — сеть Fiber подменена (локальный стенд); нет поля — настоящий Pudge Testnet |
| refs | `FrameRefs`: `x, y` — угол тайла в полном кадре; `ref_png`, `tile_png` — PNG в base64 |
| эталон и тайл | рендерит coordinator тем же образом Blender: эталон — ширина `REF_WIDTH`, `REF_SPP` = 16, денойз OpenImageDenoise **включён** (A-6); тайл `TILE_SIZE²` и кадр воркера — целевой spp, без денойза, adaptive off, тот же seed. Тайл — border-рендер со сдвигом краёв на полпикселя: `border_min_x, border_max_x = (x+0.5)/w, (x+64+0.5)/w`; `border_min_y, border_max_y = (h−y−64+0.5)/h, (h−y+0.5)/h` (Blender отбрасывает дробную часть границы; без сдвига при части `y` тайл выходит 64×65) |

## Функции

```ts
encodeAad(job_id: string, k: number, node_id: string): string        // `${job_id}:${k}:${node_id}`
invoiceDescription(job_id: string, k: number): string                // `${job_id}:${k}`
bytesToHex(b: Uint8Array): Hex;  hexToBytes(h: Hex): Uint8Array      // hexToBytes бросает на не-hex
toBase64(b: Uint8Array): string; fromBase64(s: string): Uint8Array
sha256(b: Uint8Array): Promise<Hex>
encryptFrame(png: Uint8Array, aad: string, opts?: { key?: Hex; nonce?: Hex })
  : Promise<{ key: Hex; nonce: Hex; ct: Uint8Array }>                // key 32 байта, nonce 12, ct = ct‖tag
decryptFrame(ct: Uint8Array, key: Hex, nonce: Hex, aad: string): Promise<Uint8Array | null>  // null — тег не сошёлся
merkleRoot(payment_hashes: Hex[]): Promise<Hex>   // SPEC §7.2: SHA-256(left‖right) по 32 байтам, нечётный
                                                  // последний дублируется; 1 лист — он сам; 0 — 0x00…00
isWorkerMessage(x: unknown): x is WorkerMessage   // проверка формы входящего от воркера
decodePng(png: Uint8Array, maxPixels = MAX_FRAME_PIXELS): Promise<RgbaImage>
                                                  // бросает на битом/неподдерживаемом и при width×height > maxPixels
                                                  // (проверка IHDR до распаковки); 16 бит → 8 бит
encodePng(img: RgbaImage): Promise<Uint8Array>    // RGBA 8 бит — тесты, синтетический Replay
// RgbaImage = { width: number; height: number; data: Uint8ClampedArray }  (RGBA, 4 байта на пиксель)
verifyFrame(input: VerifyInput): Promise<VerifyResult>
summarizeMetrics(rows: FrameMetrics[]): MetricsSummary   // SPEC §10.3: p50/p95 (nearest-rank), success rate —
                                                          // одна реализация для scripts/metrics.ts и /guide
```

`decodePng` строгий (ADR-0009): первый чанк — `IHDR`, `IHDR` один (методы сжатия и фильтра 0), CRC чанков верный,
`IDAT` подряд, `IEND` пустой и последний; чанки только `IHDR IDAT IEND` — то, что остаётся от кадра Blender после
`stripPng` воркера (без APNG, `PLTE`, `tRNS`, `eXIf`, `pHYs`, текста и чанков цвета); прозрачность (альфа меньше
максимума) не принимается — воркер рендерит непрозрачный кадр. Иначе исключение: кадр воркера — `SSIM_FAIL`,
такой эталон — исключение.

## `verifyFrame` (SPEC §4.5, §5.1)

Порядок, первый провал — вердикт, дальше не считаем (поля — `null`):
1. `sha256(preimage) ≠ payment_hash` → `HASH_MISMATCH` (A-1).
2. `decryptFrame(ct, preimage, nonce, aad)` = `null` → `GCM_AUTH_FAIL`.
3. PNG → серый (BT.601 luma); кадр, уменьшенный усреднением по площади до размера эталона, против эталона —
   SSIM `< ssim_min` → `SSIM_FAIL`. Кадр не декодируется → `SSIM_FAIL`, `ssim: 0`.
4. Кроп `TILE_SIZE²` в `(x, y)` против тайла: SSIM (`tile_score`) `< tile_ssim_min` или
   `laplace_ratio` = Var(Laplacian кропа) / Var(Laplacian тайла) `< laplace_ratio_min` → `TILE_FAIL`.
5. Иначе `PASS`; `png` — расшифрованный кадр (при любом вердикте после шага 2).

`thresholds` по умолчанию — `DEFAULT_THRESHOLDS`; браузер берёт их же. `verify_ms` — время шагов 1–4.

Кто виноват — тем и ответ (кадр присылает недоверенный воркер, эталон — сторона художника):
- Всё, что контролирует воркер или платёж (`ct`, `nonce`, `aad`, `preimage`, `payment_hash`, сам кадр), даёт
  **вердикт, не исключение**: не-hex `preimage`/`payment_hash` → `HASH_MISMATCH`; кадр не PNG, больше
  `MAX_FRAME_PIXELS` (1920×1080; `CUSTOM_MAX_RES` coordinator-а не выше) или меньше эталона → `SSIM_FAIL`,
  `ssim: 0`; тайл `(x, y)` выходит за кадр → `TILE_FAIL`.
- Негодный эталон — баг coordinator-а, воркер не виноват: `ref_png`/`tile_png` не декодируются, тайл не
  `TILE_SIZE²`, ширина эталона не `REF_WIDTH`, `x`/`y` не целые ≥ 0 → `verifyFrame` **бросает** `Error`.
  Coordinator при этом не включает CB (кадр в очередь, ошибка в лог), браузер показывает «cannot verify».
- Порядок: хэш → GCM → декодирование кадра → проверка эталона → SSIM → тайл. Эталон проверяется после
  декодирования кадра: кадр, который не декодируется или больше лимита, — `SSIM_FAIL` при любом эталоне.
- Coordinator ловит свой баг раньше: проверяет `ref_png`/`tile_png`/`(x, y)` и пропорцию эталона при генерации
  refs, а при старте — что `CUSTOM_MAX_RES` не больше `MAX_FRAME_PIXELS`.

## Константы (ADR-0015)

Одно место правды; модули импортируют, а не повторяют литерал.

| Экспорт | Значение |
| --- | --- |
| `WORKER_IDS` | `['w1', 'w2', 'w3']` |
| `ROGUE_MODES` | `['wrong_key', 'garbage', 'upscale']` |
| `JOB_ID_RE` | `/^[A-Za-z0-9_-]{1,64}$/` — id джоба и имя записи Replay |
| `MAX_BLEND_BYTES` | `25 * 1024 * 1024` — предел размера загружаемого `.blend` |
| `MAX_FRAME_SIDE` | `8192` — предел стороны кадра в `decodePng` (вместе с `MAX_FRAME_PIXELS`) |
| `type ReplayIndex` | `{ default: string; outputs?: Record<string, ('mp4' \| 'zip')[]> }` — файл `/replay/index.json` |

## Запись Replay

`replays/<run>/` (и `apps/web/public/replay/<run>/`): `manifest.json` (`ReplayManifest`), `events.jsonl`,
`metrics.jsonl`, `blobs/<payment_hash>.bin`, `refs/<payment_hash>.json`; необязательные `output.mp4` и
`output.zip` — результат джоба, web показывает их, если они есть. `/replay/index.json` =
`{"default": "<run>", "outputs"?: {"<run>": ["mp4", "zip"]}}` — запись по умолчанию и файлы результата записей;
пишет `npm run export-replay`. Web берёт наличие файлов из `outputs` и запросами его не проверяет (ADR-0009 п. 7).

## Фикстуры

`import { fixtures } from '@framemesh/protocol/fixtures'` — по объекту на каждый тип §6.1–6.3 (и `JobEvent`
каждого `type`), все с `satisfies`. Моки web, тесты coordinator и e2e берут их отсюда, а не пишут свои.
