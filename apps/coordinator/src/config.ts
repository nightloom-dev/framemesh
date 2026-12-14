import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { assertNetworkInfo } from '@framemesh/fnn';
import { DEFAULT_JOB_FRAMES, DEFAULT_THRESHOLDS } from '@framemesh/protocol';
import { DEFAULT_FFMPEG_TIMEOUT_MS, DEFAULT_MP4_MAX_BYTES, DEFAULT_OUTPUT_MAX_BYTES, MAX_OUTPUT_MAX_BYTES } from './output.ts';
import { DEFAULT_CKB_RPC_URL, SHANNONS_PER_CKB } from './l1/client.ts';
import { WORKER_IDS } from '@framemesh/protocol';
import type { Hex, NetworkInfo, NodeRole, Shannons, Thresholds, WorkerId } from '@framemesh/protocol';

export { WORKER_IDS };
/** A shorter token is a start error: tokens are the only thing between the internet and the payment path. */
export const MIN_TOKEN_CHARS = 16;

/** every node the coordinator reads (health, network, balances); the payment agent uses the artist's */
export const NODE_ROLES: readonly NodeRole[] = ['artist', 'hub', ...WORKER_IDS];

/** CKB L1 (Reputation Cell, Stake Cells). Present only when the key file is configured; docs/modules/coordinator-l1-impl.md */
export interface L1Config {
  /** CKB JSON-RPC endpoint (CKB_RPC_URL), default the public Pudge one */
  rpcUrl: string;
  /** absolute path of the coordinator's CKB key file (COORDINATOR_CKB_KEY_FILE): a path, never the key */
  keyFile: string;
  /** capacity of a Stake Cell in shannons (STAKE_CKB, whole CKB) */
  stakeShannons: bigint;
  /** absolute, writable directory of the saved hashes and Type ID (L1_STATE_DIR) */
  stateDir: string;
  /** a hash the node does not know for longer than this counts as dropped, ms (L1_POLL_LIMIT_MS) */
  pollLimitMs: number;
  pollIntervalMs: number;
}

export interface Config {
  /** undefined = L1 is not configured: the coordinator runs as before and the anchor route answers 503 */
  l1?: L1Config;
  host: string;
  port: number;
  rpc: Record<NodeRole, string>;
  /** the parsed network file (a setup-time snapshot: only ids, roles, funding and fees are current) */
  network: NetworkInfo;
  /** spendable balance of the artist in artist-to-hub below which health fails */
  artistMinBalance: Shannons;
  /** the hub's balance in each hub-to-worker channel below which health fails */
  hubWorkerMinBalance: Shannons;
  /** what the hub takes for forwarding, per million (HUB_FEE_PPM); the rebalance pass needs it */
  hubFeePpm: number;
  /** time between rebalance passes, ms (REBALANCE_INTERVAL_MS); 0 = off (the default) */
  rebalanceIntervalMs: number;
  blenderBin: string;
  /** absolute directory of the demo scenes the render entry reads (SCENES_DIR); required */
  scenesDir: string;
  /** the entry's own time limit, ms (RENDER_TIMEOUT_MS) */
  renderTimeoutMs: number;
  /** absolute path of the worker's render entry (RENDER_CLI); undefined = the sources next to this app */
  renderCli?: string;
  price: Shannons;
  maxFeeShannons: Shannons;
  tokens: Record<WorkerId, string>;
  workerNodes: Record<WorkerId, Hex>;
  thresholds: Thresholds;
  /** absolute directory of the Replay recordings; undefined = recording is off */
  replayDir?: string;
  /** one record stops growing at this many bytes (REPLAY_JOB_MAX_MB) */
  replayJobMaxBytes: number;
  /** the records directory is pruned to this many bytes, oldest record first (REPLAY_MAX_MB) */
  replayMaxBytes: number;
  /** an ended job's record is closed at the latest this long after its end (REPLAY_TAIL_MAX_MS) */
  replayTailMaxMs: number;
  /** absolute directory of the uploaded scenes (UPLOAD_DIR); undefined = a folder of the system's temporary directory */
  uploadDir?: string;
  /** job creations per minute and client address (JOB_RATE_PER_MIN) */
  jobRatePerMin: number;
  /** jobs allowed to wait in the queue (MAX_QUEUED_JOBS) */
  maxQueuedJobs: number;
  /** the client address is the last X-Forwarded-For entry (TRUST_PROXY=1): only when a proxy sets it */
  trustProxy: boolean;
  /** false = the demo route POST /api/demo/rogue is off (ROGUE_ROUTE=0); default on */
  rogueRoute: boolean;
  /** memory for decrypted frames of all jobs (OUTPUT_MAX_BYTES) */
  outputMaxBytes: number;
  /** absolute path of ffmpeg (FFMPEG_BIN); undefined = output.mp4 answers 503 */
  ffmpegBin?: string;
  ffmpegTimeoutMs: number;
  mp4MaxBytes: number;
}

type Env = Record<string, string | undefined>;

/** The L1 variables alone, for scripts/register-workers.ts too. No key path = undefined. Errors name the variable, never its value. */
export function loadL1Config(env: Env = process.env): L1Config | undefined {
  const get = (name: string) => env[name]?.trim() || undefined;
  const fail = (name: string, why: string): never => {
    throw new Error(`environment variable ${name} ${why}`);
  };
  const int = (name: string, dflt: string, min: number, max: number) => {
    const raw = get(name) ?? dflt;
    const n = /^\d{1,16}$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : fail(name, `must be an integer from ${min} to ${max}`);
  };
  const keyFile = get('COORDINATOR_CKB_KEY_FILE');
  if (keyFile === undefined) return undefined;
  if (!isAbsolute(keyFile)) fail('COORDINATOR_CKB_KEY_FILE', 'must be an absolute path');
  const stateDir = get('L1_STATE_DIR') ?? fail('L1_STATE_DIR', 'is missing (needed with COORDINATOR_CKB_KEY_FILE)');
  if (!isAbsolute(stateDir)) fail('L1_STATE_DIR', 'must be an absolute path');
  const rpcUrl = get('CKB_RPC_URL') ?? DEFAULT_CKB_RPC_URL;
  // a plain http endpoint would let anyone on the way answer for the chain: https, or http to this machine only
  if (!/^(https:\/\/[^\s/]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$))/.test(rpcUrl)) fail('CKB_RPC_URL', 'must be an https URL (http only for localhost)');
  return {
    rpcUrl,
    keyFile,
    stakeShannons: BigInt(int('STAKE_CKB', '200', 143, 1_000_000)) * SHANNONS_PER_CKB,
    stateDir,
    pollLimitMs: int('L1_POLL_LIMIT_MS', '300000', 1000, 3_600_000),
    pollIntervalMs: int('L1_POLL_INTERVAL_MS', '1000', 100, 60_000),
  };
}

/**
 * Every environment read of the coordinator lives here. An error names the variable and never its value
 * (a token or a path must not reach a log). Empty counts as unset.
 */
export function loadConfig(env: Env = process.env, readFile: (path: string) => string = (p) => readFileSync(p, 'utf8')): Config {
  const get = (name: string) => env[name]?.trim() || undefined;
  const need = (name: string) => get(name) ?? fail(name, 'is missing');
  const fail = (name: string, why: string): never => {
    throw new Error(`environment variable ${name} ${why}`);
  };
  const int = (name: string, raw: string, min: number, max: number) => {
    const n = /^\d{1,16}$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : fail(name, `must be an integer from ${min} to ${max}`);
  };
  const ratio = (name: string, dflt: number) => {
    const raw = get(name);
    if (raw === undefined) return dflt;
    const n = /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN;
    return n > 0 && n <= 1 ? n : fail(name, 'must be a number above 0 and at most 1');
  };

  const rpc = Object.fromEntries(
    NODE_ROLES.map((r) => {
      const name = `FNN_${r.toUpperCase()}_RPC`;
      const url = need(name);
      if (!/^https?:\/\/[^\s/]+/.test(url)) fail(name, 'must be an http(s) URL');
      return [r, url];
    }),
  ) as Record<NodeRole, string>;

  const list = need('WORKER_TOKENS').split(',').map((t) => t.trim());
  if (list.length !== WORKER_IDS.length) fail('WORKER_TOKENS', 'must hold exactly three tokens (w1, w2, w3, in this order)');
  if (list.some((t) => t.length < MIN_TOKEN_CHARS || !/^[\x21-\x7e]+$/.test(t))) {
    fail('WORKER_TOKENS', `tokens must be printable ASCII without spaces, at least ${MIN_TOKEN_CHARS} characters`);
  }
  if (new Set(list).size !== list.length) fail('WORKER_TOKENS', 'tokens must differ');
  const tokens = Object.fromEntries(WORKER_IDS.map((w, i) => [w, list[i]])) as Record<WorkerId, string>;

  const path = need('NETWORK_JSON');
  let network: NetworkInfo;
  try {
    network = JSON.parse(readFile(path)) as NetworkInfo;
  } catch {
    return fail('NETWORK_JSON', 'must name a readable JSON file');
  }
  try {
    assertNetworkInfo(network);
  } catch {
    fail('NETWORK_JSON', 'must hold a valid network description');
  }
  const workerNodes = Object.fromEntries(
    WORKER_IDS.map((w) => {
      const id = network?.nodes?.find((n) => n?.role === w)?.node_id;
      return [w, typeof id === 'string' && /^0x[0-9a-fA-F]{66}$/.test(id) ? id.toLowerCase() : fail('NETWORK_JSON', `has no valid node of ${w}`)];
    }),
  ) as Record<WorkerId, Hex>;

  const price = int('PRICE_PER_FRAME_SHANNONS', need('PRICE_PER_FRAME_SHANNONS'), 1, Number.MAX_SAFE_INTEGER);
  const minBalance = (name: string, dflt: number) => {
    const raw = get(name);
    return raw === undefined ? dflt : int(name, raw, 1, Number.MAX_SAFE_INTEGER);
  };

  const abs = (name: string, v: string) => (v.startsWith('/') ? v : fail(name, 'must be an absolute path'));
  const scenesDir = abs('SCENES_DIR', need('SCENES_DIR'));
  const renderCli = get('RENDER_CLI');
  if (renderCli !== undefined) abs('RENDER_CLI', renderCli);
  const renderTimeoutMs = int('RENDER_TIMEOUT_MS', get('RENDER_TIMEOUT_MS') ?? '60000', 1000, 300000);
  const replayDir = get('REPLAY_DIR');
  if (replayDir !== undefined && !isAbsolute(replayDir)) fail('REPLAY_DIR', 'must be an absolute path');
  const replayJobMaxMb = int('REPLAY_JOB_MAX_MB', get('REPLAY_JOB_MAX_MB') ?? '64', 1, 100000);
  const replayMaxMb = int('REPLAY_MAX_MB', get('REPLAY_MAX_MB') ?? '1024', 1, 10000000);
  if (replayMaxMb < replayJobMaxMb * 2) fail('REPLAY_MAX_MB', 'must be at least twice REPLAY_JOB_MAX_MB');

  const uploadDir = get('UPLOAD_DIR');
  if (uploadDir !== undefined) abs('UPLOAD_DIR', uploadDir);
  const trust = get('TRUST_PROXY');
  if (trust !== undefined && trust !== '0' && trust !== '1') fail('TRUST_PROXY', 'must be 0 or 1');

  const rogue = get('ROGUE_ROUTE');
  if (rogue !== undefined && rogue !== '0' && rogue !== '1') fail('ROGUE_ROUTE', 'must be 0 or 1');

  const ffmpegBin = get('FFMPEG_BIN');
  if (ffmpegBin !== undefined) abs('FFMPEG_BIN', ffmpegBin);

  const l1 = loadL1Config(env);

  return {
    ...(l1 ? { l1 } : {}),
    replayDir,
    replayJobMaxBytes: replayJobMaxMb * 1024 * 1024,
    replayMaxBytes: replayMaxMb * 1024 * 1024,
    replayTailMaxMs: int('REPLAY_TAIL_MAX_MS', get('REPLAY_TAIL_MAX_MS') ?? '300000', 1000, 3600000),
    ...(uploadDir ? { uploadDir } : {}),
    jobRatePerMin: int('JOB_RATE_PER_MIN', get('JOB_RATE_PER_MIN') ?? '10', 1, 100000),
    maxQueuedJobs: int('MAX_QUEUED_JOBS', get('MAX_QUEUED_JOBS') ?? '16', 1, 1000),
    trustProxy: trust === '1',
    rogueRoute: rogue !== '0',
    outputMaxBytes: int('OUTPUT_MAX_BYTES', get('OUTPUT_MAX_BYTES') ?? String(DEFAULT_OUTPUT_MAX_BYTES), 1, MAX_OUTPUT_MAX_BYTES),
    ...(ffmpegBin ? { ffmpegBin } : {}),
    ffmpegTimeoutMs: int('FFMPEG_TIMEOUT_MS', get('FFMPEG_TIMEOUT_MS') ?? String(DEFAULT_FFMPEG_TIMEOUT_MS), 1000, 1_800_000),
    mp4MaxBytes: int('MP4_MAX_BYTES', get('MP4_MAX_BYTES') ?? String(DEFAULT_MP4_MAX_BYTES), 1, MAX_OUTPUT_MAX_BYTES),
    host: get('COORDINATOR_HOST') ?? '0.0.0.0',
    port: int('COORDINATOR_PORT', get('COORDINATOR_PORT') ?? '8080', 0, 65535),
    rpc,
    network,
    // defaults: the artist can pay a whole default job, the hub can pay a worker's next frame
    artistMinBalance: minBalance('ARTIST_MIN_BALANCE_SHANNONS', price * DEFAULT_JOB_FRAMES),
    hubWorkerMinBalance: minBalance('HUB_WORKER_MIN_BALANCE_SHANNONS', price),
    hubFeePpm: int('HUB_FEE_PPM', get('HUB_FEE_PPM') ?? '50000', 0, 1_000_000),
    rebalanceIntervalMs: int('REBALANCE_INTERVAL_MS', get('REBALANCE_INTERVAL_MS') ?? '0', 0, 86_400_000),
    blenderBin: get('BLENDER_BIN') ?? '/opt/blender/blender',
    scenesDir,
    renderTimeoutMs,
    ...(renderCli ? { renderCli } : {}),
    price,
    maxFeeShannons: int('MAX_FEE_SHANNONS', need('MAX_FEE_SHANNONS'), 1, Number.MAX_SAFE_INTEGER),
    tokens,
    workerNodes,
    thresholds: {
      ssim_min: ratio('SSIM_MIN', DEFAULT_THRESHOLDS.ssim_min),
      tile_ssim_min: ratio('TILE_SSIM_MIN', DEFAULT_THRESHOLDS.tile_ssim_min),
      laplace_ratio_min: ratio('LAPLACE_RATIO_MIN', DEFAULT_THRESHOLDS.laplace_ratio_min),
    },
  };
}
