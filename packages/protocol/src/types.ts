// Контракт protocol v0 (ADR-0005, docs/architecture/contracts/protocol.md).
// Изменение экспортов — ADR naezo + approve unwinned (PHASE0 §3).
// Поля snake_case — как в SPEC и на проводе.

/** hex с префиксом 0x, нижний регистр (SPEC §4.7). */
export type Hex = `0x${string}`;
/** Целые shannon, JSON-число (≤ 2^53). 1 CKB = 1e8 shannon. */
export type Shannons = number;

export type WorkerId = 'w1' | 'w2' | 'w3';
export type NodeRole = 'artist' | 'hub' | WorkerId;
export type DemoSceneId = 'neon-fiber-crystal' | 'architectural-loft' | 'low-poly-cyber-rover';
export type RogueMode = 'garbage' | 'upscale' | 'wrong_key';
export type JobStatus = 'queued' | 'running' | 'paused' | 'cancelled' | 'done' | 'failed';

/** Причины срабатывания Circuit Breaker (SPEC §5.3). */
export type CbReason = 'GCM_AUTH_FAIL' | 'SSIM_FAIL' | 'TILE_FAIL' | 'INVOICE_FAIL';
/** Провал проверки кадра. HASH_MISMATCH: SHA-256(preimage) ≠ payment_hash (A-1). */
export type VerifyFail = 'HASH_MISMATCH' | 'GCM_AUTH_FAIL' | 'SSIM_FAIL' | 'TILE_FAIL';
export type Verdict = 'PASS' | VerifyFail;

/** Декодированный PNG: RGBA 8 бит, 4 байта на пиксель, построчно. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface Resolution {
  width: number;
  height: number;
}

// ---------- HTTP (SPEC §6.1) ----------

/** POST /api/jobs: JSON или multipart — поле blend (файл), frames, price и необязательные width, height, spp (только multipart). */
export interface CreateJobRequest {
  scene_id: DemoSceneId;
  frames?: number;
  price?: Shannons;
}

export interface CreateJobResponse {
  job_id: string;
  status: JobStatus;
  position?: number;
  eta_s?: number;
}

export interface FrameVerdict {
  k: number;
  worker: WorkerId;
  verdict: Verdict;
}

export interface AnchorInfo {
  tx_hash: Hex;
  status: 'pending' | 'committed';
}

/** GET /api/jobs/:id */
export interface JobInfo {
  job_id: string;
  /** id демо-сцены или 'upload' для загруженного .blend */
  scene: DemoSceneId | 'upload';
  status: JobStatus;
  frames: number;
  price: Shannons;
  position?: number;
  eta_s?: number;
  /** кадров с PASS */
  verified: number;
  /** последний вердикт по каждому проверенному кадру, по возрастанию k */
  verdicts: FrameVerdict[];
  anchor?: AnchorInfo;
}

/** POST /api/jobs/:id/{pause,resume,cancel} */
export interface JobControlResponse {
  job_id: string;
  status: JobStatus;
}

/** POST /api/jobs/:id/anchor */
export interface AnchorResponse {
  tx_hash: Hex;
}

/** GET /api/jobs/:id/refs/:k — 404 до frame_paid(k). PNG в base64. */
export interface FrameRefs {
  k: number;
  /** левый верхний угол тайла в пикселях полного кадра */
  x: number;
  y: number;
  /** эталон: ширина REF_WIDTH, та же пропорция, что у кадра, REF_SPP */
  ref_png: string;
  /** тайл TILE_SIZE×TILE_SIZE в полном качестве */
  tile_png: string;
}

export interface NetworkNode {
  role: NodeRole;
  node_id: Hex;
}

export interface NetworkChannel {
  channel_id: Hex;
  /** кто открыл канал */
  from: NodeRole;
  to: NodeRole;
  funding_tx: Hex;
  capacity: Shannons;
  /** local_balance стороны `from` */
  local_balance: Shannons;
  remote_balance: Shannons;
  fee_ppm: number;
  ready: boolean;
}

/** GET /api/network */
export interface NetworkInfo {
  nodes: NetworkNode[];
  channels: NetworkChannel[];
  hub_peers: Hex[];
  /** шаблон ссылки на tx в Explorer, `{tx}` заменяется на хеш */
  explorer_tx_url: string;
  /** true — сеть Fiber подменена локальным стендом; нет поля или false — настоящий Pudge Testnet */
  simulated?: boolean;
}

/** POST /api/demo/rogue; ответ — то же тело */
export interface RogueRequest {
  worker: WorkerId;
  mode: RogueMode | null;
}

export interface HealthCheck {
  ok: boolean;
  detail?: string;
}

/** GET /api/health — 200 при ok, иначе 503 */
export interface HealthResponse {
  ok: boolean;
  checks: Record<string, HealthCheck>;
}

export interface ApiError {
  error: string;
}

// ---------- WS /ws/jobs/:id (SPEC §6.2) ----------
// Каждое событие несёт `ts` — мс с эпохи. При подключении сервер шлёт историю джоба.

interface EventBase {
  ts: number;
}

export interface JobStateEvent extends EventBase {
  type: 'job_state';
  status: JobStatus;
  position?: number;
  eta_s?: number;
}

export interface FrameAssignedEvent extends EventBase {
  type: 'frame_assigned';
  k: number;
  worker: WorkerId;
}

export interface FrameEncryptedEvent extends EventBase {
  type: 'frame_encrypted';
  k: number;
  worker: WorkerId;
  invoice: string;
  payment_hash: Hex;
  nonce: Hex;
  aad: string;
}

export interface FramePaidEvent extends EventBase {
  type: 'frame_paid';
  k: number;
  preimage: Hex;
  fee: Shannons;
  payment_ms: number;
}

export interface FrameVerifiedEvent extends EventBase {
  type: 'frame_verified';
  k: number;
  /** null — уровень не дошёл до расчёта (провал раньше) */
  ssim: number | null;
  tile_score: number | null;
  laplace_ratio: number | null;
  verify_ms: number;
  verdict: Verdict;
}

export interface CircuitBreakerEvent extends EventBase {
  type: 'circuit_breaker';
  k: number;
  worker: WorkerId;
  reason: CbReason;
  /** цена кадра + комиссия; для INVOICE_FAIL — 0 */
  loss: Shannons;
}

/** local_balance: artist — Artist в канале Artist→Hub; hub — сумма по всем каналам Hub; workers — Wi в Hub→Wi. */
export interface BalancesEvent extends EventBase {
  type: 'balances';
  artist: Shannons;
  hub: Shannons;
  workers: Record<WorkerId, Shannons>;
}

export interface JobDoneEvent extends EventBase {
  type: 'job_done';
}

export type JobEvent =
  | JobStateEvent
  | FrameAssignedEvent
  | FrameEncryptedEvent
  | FramePaidEvent
  | FrameVerifiedEvent
  | CircuitBreakerEvent
  | BalancesEvent
  | JobDoneEvent;

// ---------- WS /ws/worker (SPEC §6.3) ----------

export interface HelloMessage {
  type: 'hello';
  worker: WorkerId;
  node_id: Hex;
  token: string;
}

/** после успешного PUT /api/frames/:job/:k */
export interface FrameReadyMessage {
  type: 'frame_ready';
  job_id: string;
  k: number;
  nonce: Hex;
  aad: string;
  invoice: string;
  /** время рендера и шифрования на воркере, мс (для FrameMetrics) */
  render_ms?: number;
  encrypt_ms?: number;
}

export interface FrameErrorMessage {
  type: 'frame_error';
  job_id: string;
  k: number;
  error: string;
}

export type WorkerMessage = HelloMessage | FrameReadyMessage | FrameErrorMessage;

export interface AssignMessage {
  type: 'assign';
  job_id: string;
  /** индекс кадра в джобе с 0; кадр Blender = frame_start сцены + k */
  k: number;
  seed_k: number;
  spp: number;
  res: Resolution;
  /** демо-сцена из образа воркера или 'upload' — GET /api/jobs/:id/scene с токеном */
  scene: DemoSceneId | 'upload';
  /** сумма инвойса кадра: воркер зовёт new_invoice({amount}) */
  price?: Shannons;
}

export interface CancelMessage {
  type: 'cancel';
  job_id: string;
}

export interface RogueMessage {
  type: 'rogue';
  mode: RogueMode | null;
}

export type CoordinatorMessage = AssignMessage | CancelMessage | RogueMessage;

// ---------- Верификатор (SPEC §4.5, §5.1) ----------

export interface Thresholds {
  ssim_min: number;
  tile_ssim_min: number;
  laplace_ratio_min: number;
}

export interface VerifyInput {
  /** ct‖tag */
  ct: Uint8Array;
  nonce: Hex;
  aad: string;
  payment_hash: Hex;
  preimage: Hex;
  ref_png: Uint8Array;
  tile_png: Uint8Array;
  x: number;
  y: number;
  thresholds?: Thresholds;
}

export interface VerifyResult {
  verdict: Verdict;
  ssim: number | null;
  tile_score: number | null;
  laplace_ratio: number | null;
  verify_ms: number;
  /** расшифрованный PNG, если GCM прошёл */
  png?: Uint8Array;
}

// ---------- Метрики и Replay (SPEC §9.4, §10.3) ----------

/** строка replays/<run>/metrics.jsonl */
export interface FrameMetrics {
  k: number;
  worker: WorkerId;
  render_ms: number;
  encrypt_ms: number;
  payment_ms: number;
  verify_ms: number;
  blob_bytes: number;
  fee: Shannons;
  verdict: Verdict;
}

/** Сводка по FrameMetrics (SPEC §10.3); перцентили — nearest-rank. */
export interface MetricsSummary {
  frames: number;
  passed: number;
  success_rate: number;
  render_ms: { p50: number; p95: number };
  encrypt_ms: { p50: number; p95: number };
  payment_ms: { p50: number; p95: number };
  verify_ms: { p50: number; p95: number };
  blob_bytes_avg: number;
  fee_total: Shannons;
}

/**
 * replays/<run>/manifest.json. Рядом: events.jsonl (JobEvent по строке), metrics.jsonl,
 * blobs/<payment_hash>.bin (ct‖tag), refs/<payment_hash>.json (FrameRefs).
 */
export interface ReplayManifest {
  version: 1;
  run: string;
  job_id: string;
  scene: DemoSceneId | 'upload';
  frames: number;
  price: Shannons;
  started_at: string;
  network: NetworkInfo;
}

/** Файл /replay/index.json (ADR-0009 п. 7): запись по умолчанию и какие файлы результата есть у каждой записи. */
export interface ReplayIndex {
  default: string;
  outputs?: Record<string, ('mp4' | 'zip')[]>;
}
