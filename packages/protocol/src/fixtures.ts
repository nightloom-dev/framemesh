// Fixtures for every DTO, event and message (ADR-0005). Values are consistent: one job_id, k, worker, payment_hash.
import { WORKER_IDS } from './constants.ts';
import type {
  AnchorResponse,
  ApiError,
  CoordinatorMessage,
  CreateJobRequest,
  CreateJobResponse,
  FrameMetrics,
  FrameRefs,
  HealthResponse,
  JobControlResponse,
  JobEvent,
  JobInfo,
  NetworkInfo,
  ReplayManifest,
  RogueRequest,
  WorkerMessage,
} from './types.ts';

const job_id = 'job-demo-1';
const k = 3;
const node_id = `0x02${'ab'.repeat(32)}` as const; // w1, 33 bytes
const payment_hash = '0x9f72ea0cf49536e3c66c787f705186df9a4378083753ae9536d65b3ad7fcddc4'; // SHA-256(preimage)
const preimage = `0x${'22'.repeat(32)}` as const;
const nonce = `0x${'33'.repeat(12)}` as const;
const tx_hash = `0x${'44'.repeat(32)}` as const;
const aad = `${job_id}:${k}:${node_id}`;
const invoice = 'fibt150000000001pdemo0pp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygsdq5vdhkven9v5sxyetpdees';

const network = {
  nodes: [
    { role: 'artist', node_id: `0x02${'a1'.repeat(32)}` },
    { role: 'hub', node_id: `0x02${'b2'.repeat(32)}` },
    { role: 'w1', node_id },
    { role: 'w2', node_id: `0x02${'c2'.repeat(32)}` },
    { role: 'w3', node_id: `0x02${'c3'.repeat(32)}` },
  ],
  channels: [
    {
      channel_id: `0x${'55'.repeat(32)}`,
      from: 'artist',
      to: 'hub',
      funding_tx: tx_hash,
      capacity: 100_000_000_000,
      local_balance: 99_984_985_000, // minus frame price and fee
      remote_balance: 15_015_000,
      fee_ppm: 1000,
      ready: true,
    },
    ...WORKER_IDS.map((to, i) => ({
      channel_id: `0x${`6${i + 1}`.repeat(32)}` as const,
      from: 'hub' as const,
      to,
      funding_tx: tx_hash,
      capacity: 10_000_000_000,
      local_balance: to === 'w1' ? 9_985_000_000 : 10_000_000_000,
      remote_balance: to === 'w1' ? 15_000_000 : 0,
      fee_ppm: 1000,
      ready: true,
    })),
  ],
  hub_peers: [node_id, `0x02${'c2'.repeat(32)}`, `0x02${'c3'.repeat(32)}`],
  explorer_tx_url: 'https://pudge.explorer.nervos.org/transaction/{tx}',
} satisfies NetworkInfo;

export const fixtures = {
  createJobRequest: { scene_id: 'neon-fiber-crystal', frames: 24, price: 15_000_000 } satisfies CreateJobRequest,
  createJobResponse: { job_id, status: 'queued', position: 1, eta_s: 60 } satisfies CreateJobResponse,
  jobInfo: {
    job_id,
    scene: 'neon-fiber-crystal',
    status: 'running',
    frames: 24,
    price: 15_000_000,
    verified: 1,
    verdicts: [{ k, worker: 'w1', verdict: 'PASS' }],
    anchor: { tx_hash, status: 'pending' },
  } satisfies JobInfo,
  jobControlResponse: { job_id, status: 'paused' } satisfies JobControlResponse,
  anchorResponse: { tx_hash } satisfies AnchorResponse,
  frameRefs: { k, x: 128, y: 64, ref_png: 'iVBORw0KGgo=', tile_png: 'iVBORw0KGgo=' } satisfies FrameRefs,
  networkInfo: network,
  rogueRequest: { worker: 'w2', mode: 'garbage' } satisfies RogueRequest,
  healthResponse: {
    ok: true,
    checks: { fnn_hub: { ok: true }, blender: { ok: true, detail: '4.2' } },
  } satisfies HealthResponse,
  apiError: { error: 'job not found' } satisfies ApiError,

  /** one event per type; a missing one is a tsc error */
  events: {
    job_state: { type: 'job_state', ts: 1_765_000_000_000, status: 'running', position: 0, eta_s: 30 },
    frame_assigned: { type: 'frame_assigned', ts: 1_765_000_000_100, k, worker: 'w1' },
    frame_encrypted: {
      type: 'frame_encrypted',
      ts: 1_765_000_002_000,
      k,
      worker: 'w1',
      invoice,
      payment_hash,
      nonce,
      aad,
    },
    frame_paid: { type: 'frame_paid', ts: 1_765_000_002_500, k, preimage, fee: 15_000, payment_ms: 120 },
    frame_verified: {
      type: 'frame_verified',
      ts: 1_765_000_002_700,
      k,
      ssim: 0.93,
      tile_score: 0.91,
      laplace_ratio: 0.88,
      verify_ms: 42,
      verdict: 'PASS',
    },
    circuit_breaker: {
      type: 'circuit_breaker',
      ts: 1_765_000_003_000,
      k: 4,
      worker: 'w2',
      reason: 'GCM_AUTH_FAIL',
      loss: 15_015_000,
    },
    balances: {
      type: 'balances',
      ts: 1_765_000_003_100,
      artist: 99_984_985_000,
      hub: 30_000_015_000, // 15_015_000 in the Artist→Hub channel + 3 Hub→Wi channels
      workers: { w1: 15_000_000, w2: 0, w3: 0 },
    },
    job_done: { type: 'job_done', ts: 1_765_000_009_000 },
  } satisfies { [T in JobEvent['type']]: Extract<JobEvent, { type: T }> },

  workerMessages: {
    hello: { type: 'hello', worker: 'w1', node_id, token: 'demo-token-w1' },
    frame_ready: { type: 'frame_ready', job_id, k, nonce, aad, invoice, render_ms: 2100, encrypt_ms: 8 },
    frame_error: { type: 'frame_error', job_id, k, error: 'blender exited with code 1' },
  } satisfies { [T in WorkerMessage['type']]: Extract<WorkerMessage, { type: T }> },

  coordinatorMessages: {
    assign: {
      type: 'assign',
      job_id,
      k,
      seed_k: 3,
      spp: 12,
      res: { width: 384, height: 216 },
      scene: 'neon-fiber-crystal',
      price: 15_000_000,
    },
    cancel: { type: 'cancel', job_id },
    rogue: { type: 'rogue', mode: 'garbage' },
  } satisfies { [T in CoordinatorMessage['type']]: Extract<CoordinatorMessage, { type: T }> },

  frameMetrics: {
    k,
    worker: 'w1',
    render_ms: 2100,
    encrypt_ms: 8,
    payment_ms: 120,
    verify_ms: 42,
    blob_bytes: 250_016,
    fee: 15_000,
    verdict: 'PASS',
  } satisfies FrameMetrics,
  replayManifest: {
    version: 1,
    run: 'demo-run-1',
    job_id,
    scene: 'neon-fiber-crystal',
    frames: 24,
    price: 15_000_000,
    started_at: '2026-12-13T10:42:00Z',
    network,
  } satisfies ReplayManifest,
};
