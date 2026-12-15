import { mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createFnn, rebalance } from '@framemesh/fnn';
import type { Fnn } from '@framemesh/fnn';
import type { NodeRole } from '@framemesh/protocol';
import { createFrameBlobs } from './blobs.ts';
import { loadConfig, NODE_ROLES } from './config.ts';
import { isExecutable, NODE_TIMEOUT_MS } from './network.ts';
import { createPaymentAgent } from './payments.ts';
import { createBlenderRenderer } from './blender-renderer.ts';
import { createReferences } from './refs.ts';
import type { RefsJob } from './refs.ts';
import { createOutput } from './output.ts';
import { createReplayRecorder } from './replay.ts';
import { createRateLimiter } from './limits.ts';
import { createUploadStore } from './upload.ts';
import { join } from 'node:path';
import { createAnchorQueue } from './l1/anchor-queue.ts';
import { lockState } from './l1/state-file.ts';
import { tmpdir } from 'node:os';
import { createRebalanceTimer } from './rebalance-timer.ts';
import { createApiServer } from './server.ts';

const isDirectory = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
const isFile = (p: string) => statSync(p, { throwIfNoEntry: false })?.isFile() === true;

export interface Running {
  address: { port: number; address: string };
  /** closes sockets, the server and the payment agent */
  stop(): Promise<void>;
}

/** Reads the configuration, wires everything, listens. Importing this module starts nothing. */
export async function start(env: Record<string, string | undefined> = process.env, log: (line: string) => void = console.log): Promise<Running> {
  // the L1 state lock is released on any start failure after it was taken, and by stop()
  const lock: { release?: () => void } = {};
  try {
    return await startLocked(env, log, lock);
  } catch (err) {
    lock.release?.();
    throw err;
  }
}

async function startLocked(env: Record<string, string | undefined>, log: (line: string) => void, lock: { release?: () => void }): Promise<Running> {
  const cfg = loadConfig(env);
  const logger = (msg: string, err?: unknown) => log(err === undefined ? msg : `${msg}: ${err instanceof Error ? err.message : 'error'}`);
  // a wrong path would fail every job at run time: refuse to start instead (messages name the variable, not the path)
  if (!isExecutable(cfg.blenderBin)) throw new Error('environment variable BLENDER_BIN must name an executable file');
  if (!isDirectory(cfg.scenesDir)) throw new Error('environment variable SCENES_DIR must name an existing directory');
  const entry = cfg.renderCli ?? fileURLToPath(new URL('../../worker/src/render-cli.ts', import.meta.url));
  if (!isFile(entry)) throw new Error('environment variable RENDER_CLI must name the render entry file (the worker\'s render-cli.ts)');
  // L1 is optional: without a key file the coordinator runs as before and the anchor route answers 503
  let anchors: ReturnType<typeof createAnchorQueue> | undefined;
  if (cfg.l1) {
    if (!isFile(cfg.l1.keyFile)) throw new Error('environment variable COORDINATOR_CKB_KEY_FILE must name an existing file');
    mkdirSync(cfg.l1.stateDir, { recursive: true });
    lock.release = lockState(join(cfg.l1.stateDir, 'anchor-state.json')); // one coordinator per state directory
    const { createCccL1 } = await import('./l1/ccc-client.ts'); // ccc is loaded only when L1 is on
    anchors = createAnchorQueue({
      l1: createCccL1({ rpcUrl: cfg.l1.rpcUrl, keyFile: cfg.l1.keyFile }), // already guarded: Pudge only
      stateFile: join(cfg.l1.stateDir, 'anchor-state.json'),
      pollIntervalMs: cfg.l1.pollIntervalMs,
      pollLimitMs: cfg.l1.pollLimitMs,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      log: (m) => log(m),
    });
  }
  const blobs = createFrameBlobs();
  const uploads = createUploadStore(cfg.uploadDir ?? join(tmpdir(), 'framemesh-uploads'));
  uploads.sweep(); // leftovers of jobs of a previous run
  const renderer = createBlenderRenderer({
    entry,
    blenderBin: cfg.blenderBin,
    scenesDir: cfg.scenesDir,
    uploadDir: (id) => uploads.dirOf(id),
    renderTimeoutMs: cfg.renderTimeoutMs,
    log: (m) => log(m),
  });
  const jobSpecs = new Map<string, RefsJob>();
  const references = createReferences({ renderer, jobs: (id) => jobSpecs.get(id) });
  const agent = createPaymentAgent({
    fnn: createFnn(cfg.rpc.artist),
    workerNodes: cfg.workerNodes,
    blobs,
    refs: references,
    maxFeeShannons: cfg.maxFeeShannons,
    price: cfg.price,
    thresholds: cfg.thresholds,
    log: (m) => log(m),
  });
  const replay = cfg.replayDir ? createReplayRecorder({ dir: cfg.replayDir, network: cfg.network, log, jobMaxBytes: cfg.replayJobMaxBytes, totalMaxBytes: cfg.replayMaxBytes, tailMaxMs: cfg.replayTailMaxMs }) : undefined;
  // separate clients with a short timeout: a slow node must not hold a health or network answer for the default 10 s
  const nodes = Object.fromEntries(NODE_ROLES.map((r) => [r, createFnn(cfg.rpc[r], { timeout_ms: NODE_TIMEOUT_MS })])) as Record<NodeRole, Fnn>;
  if (cfg.ffmpegBin && !isExecutable(cfg.ffmpegBin)) log('FFMPEG_BIN is not an executable file: output.mp4 will answer 503');
  const output = createOutput({
    maxBytes: cfg.outputMaxBytes,
    ffmpegBin: cfg.ffmpegBin,
    ffmpegTimeoutMs: cfg.ffmpegTimeoutMs,
    mp4MaxBytes: cfg.mp4MaxBytes,
    job: (id) => server.coordinator.info(id),
    log: (m) => log(m),
  });
  const server = createApiServer({
    output,
    fiber: {
      nodes,
      network: cfg.network,
      artistMinBalance: cfg.artistMinBalance,
      hubWorkerMinBalance: cfg.hubWorkerMinBalance,
      blenderOk: () => isExecutable(cfg.blenderBin),
    },
    payments: agent,
    references,
    refs: references,
    jobCreated: (id, spec) => jobSpecs.set(id, spec),
    jobEnded: (id) => references.abort(id),
    jobForgotten: (id) => (references.forget(id), jobSpecs.delete(id)),
    uploads,
    scenes: uploads,
    rateLimit: createRateLimiter({ max: cfg.jobRatePerMin, windowMs: 60_000 }),
    trustProxy: cfg.trustProxy,
    rogueRoute: cfg.rogueRoute,
    maxQueuedJobs: cfg.maxQueuedJobs,
    blobs,
    tokens: cfg.tokens,
    workerNodes: cfg.workerNodes,
    price: cfg.price,
    maxFeeShannons: cfg.maxFeeShannons,
    log: logger,
    replay,
    anchors,
  });
  try {
    const address = await server.listen(cfg.port, cfg.host);
    log(`coordinator listening on ${address.address}:${address.port}`);
    anchors?.resume();
    const timer = createRebalanceTimer({
      intervalMs: cfg.rebalanceIntervalMs,
      busy: () => server.coordinator.hasActiveJob(),
      run: () => rebalance({ nodes, minBalance: cfg.artistMinBalance, hubFeePpm: cfg.hubFeePpm }),
      log: (m) => log(m),
    });
    return {
      address,
      async stop() {
        try {
          await timer.stop(); // waits for a running pass
          await server.close();
          agent.close();
          await replay?.close();
        } finally {
          lock.release?.(); // also when a close rejects: the same process must be able to start again
        }
      },
    };
  } catch (err) {
    agent.close();
    throw err;
  }
}

if (import.meta.main) {
  try {
    const running = await start();
    let stopping = false;
    for (const sig of ['SIGINT', 'SIGTERM'] as const) {
      process.on(sig, () => {
        if (stopping) return;
        stopping = true;
        running.stop().then(() => process.exit(0), (err) => (console.error('shutdown failed', err), process.exit(1)));
      });
    }
  } catch (err) {
    console.error(`coordinator: ${err instanceof Error ? err.message : 'start failed'}`);
    process.exit(1);
  }
}
