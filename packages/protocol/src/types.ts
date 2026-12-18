// protocol v0 contract (ADR-0005, docs/architecture/contracts/protocol.md).
// Changing exports takes an ADR by naezo + approval by unwinned (PHASE0 §3).
// Fields are snake_case, as in SPEC and on the wire.

/** Lowercase hex with a 0x prefix (SPEC §4.7). */
export type Hex = `0x${string}`;
/** Integer shannons as a JSON number (≤ 2^53). 1 CKB = 1e8 shannons. */
export type Shannons = number;

export type WorkerId = 'w1' | 'w2' | 'w3';
export type NodeRole = 'artist' | 'hub' | WorkerId;
export type DemoSceneId = 'neon-fiber-crystal' | 'architectural-loft' | 'low-poly-cyber-rover';
export type RogueMode = 'garbage' | 'upscale' | 'wrong_key';
export type JobStatus = 'queued' | 'running' | 'paused' | 'cancelled' | 'done' | 'failed';

/** Circuit Breaker trip reasons (SPEC §5.3). */
export type CbReason = 'GCM_AUTH_FAIL' | 'SSIM_FAIL' | 'TILE_FAIL' | 'INVOICE_FAIL';
/** Frame verification failure. HASH_MISMATCH: SHA-256(preimage) ≠ payment_hash (A-1). */
export type VerifyFail = 'HASH_MISMATCH' | 'GCM_AUTH_FAIL' | 'SSIM_FAIL' | 'TILE_FAIL';
export type Verdict = 'PASS' | VerifyFail;

/** Decoded PNG: 8-bit RGBA, 4 bytes per pixel, row by row. */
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

/** POST /api/jobs: JSON, or multipart with a blend field (file), frames, price and optional width, height, spp (multipart only). */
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
  /** demo scene id, or 'upload' for an uploaded .blend */
  scene: DemoSceneId | 'upload';
  status: JobStatus;
  frames: number;
  price: Shannons;
  position?: number;
  eta_s?: number;
  /** frames with PASS */
  verified: number;
  /** latest verdict for each verified frame, ascending by k */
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

/** GET /api/jobs/:id/refs/:k — 404 until frame_paid(k). PNGs in base64. */
export interface FrameRefs {
  k: number;
  /** top-left corner of the tile, in full-frame pixels */
  x: number;
  y: number;
  /** reference render: REF_WIDTH wide, same aspect ratio as the frame, REF_SPP */
  ref_png: string;
  /** TILE_SIZE×TILE_SIZE tile at full quality */
  tile_png: string;
}

export interface NetworkNode {
  role: NodeRole;
  node_id: Hex;
}

export interface NetworkChannel {
  channel_id: Hex;
  /** who opened the channel */
  from: NodeRole;
  to: NodeRole;
  funding_tx: Hex;
  capacity: Shannons;
  /** local_balance of the `from` side */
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
  /** Explorer tx link template; `{tx}` is replaced with the hash */
  explorer_tx_url: string;
  /** true: the Fiber network is replaced by a local stand; absent or false: the real Pudge Testnet */
  simulated?: boolean;
}

/** POST /api/demo/rogue; the response echoes the body */
export interface RogueRequest {
  worker: WorkerId;
  mode: RogueMode | null;
}

export interface HealthCheck {
  ok: boolean;
  detail?: string;
}

/** GET /api/health — 200 when ok, otherwise 503 */
export interface HealthResponse {
  ok: boolean;
  checks: Record<string, HealthCheck>;
}

export interface ApiError {
  error: string;
}

// ---------- WS /ws/jobs/:id (SPEC §6.2) ----------
// Every event carries `ts` (ms since epoch). On connect the server sends the job history.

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
  /** null: this level was not reached (an earlier check failed) */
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
  /** frame price + fee; 0 for INVOICE_FAIL */
  loss: Shannons;
}

/** local_balance: artist is Artist's side of Artist→Hub; hub is the sum over all Hub channels; workers is Wi's side of Hub→Wi. */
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

/** sent after a successful PUT /api/frames/:job/:k */
export interface FrameReadyMessage {
  type: 'frame_ready';
  job_id: string;
  k: number;
  nonce: Hex;
  aad: string;
  invoice: string;
  /** render and encryption time on the worker, ms (for FrameMetrics) */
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
  /** 0-based frame index within the job; Blender frame = scene frame_start + k */
  k: number;
  seed_k: number;
  spp: number;
  res: Resolution;
  /** demo scene from the worker image, or 'upload': fetched via GET /api/jobs/:id/scene with the token */
  scene: DemoSceneId | 'upload';
  /** frame invoice amount: the worker calls new_invoice({amount}) */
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

// ---------- Verifier (SPEC §4.5, §5.1) ----------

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
  /** decrypted PNG, if GCM passed */
  png?: Uint8Array;
}

// ---------- Metrics and Replay (SPEC §9.4, §10.3) ----------

/** one line of replays/<run>/metrics.jsonl */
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

/** FrameMetrics summary (SPEC §10.3); percentiles are nearest-rank. */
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
 * replays/<run>/manifest.json. Alongside: events.jsonl (one JobEvent per line), metrics.jsonl,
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

/** /replay/index.json (ADR-0009 item 7): the default recording and which output files each recording has. */
export interface ReplayIndex {
  default: string;
  outputs?: Record<string, ('mp4' | 'zip')[]>;
}
