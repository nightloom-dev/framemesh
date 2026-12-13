import { createFnn } from '@framemesh/fnn';
import type { FrameRefs } from '@framemesh/protocol';
import { createFrameBlobs } from './blobs.ts';
import { loadConfig } from './config.ts';
import { createPaymentAgent } from './payments.ts';
import type { FrameReferences } from './payments.ts';
import { createApiServer } from './server.ts';

/**
 * PLACEHOLDER until the references task, kept here and only here: `prepare` rejects, so the engine never assigns a
 * frame, nothing is paid and the job ends `failed` after MAX_REQUEUES attempts; `get` rejects too. Replace this object
 * with the real references (and drop the warning in `start`).
 */
export const placeholderReferences: FrameReferences & { prepare(job_id: string, k: number): Promise<void> } = {
  async prepare() {
    throw new Error('references are not configured (placeholder)');
  },
  async get(): Promise<FrameRefs> {
    throw new Error('references are not configured (placeholder)');
  },
};

export interface Running {
  address: { port: number; address: string };
  /** closes sockets, the server and the payment agent */
  stop(): Promise<void>;
}

/** Reads the configuration, wires everything, listens. Importing this module starts nothing. */
export async function start(env: Record<string, string | undefined> = process.env, log: (line: string) => void = console.log): Promise<Running> {
  const cfg = loadConfig(env);
  const logger = (msg: string, err?: unknown) => log(err === undefined ? msg : `${msg}: ${err instanceof Error ? err.message : 'error'}`);
  log('WARNING: references are not configured: no frame will be assigned or paid until the references task lands');
  const blobs = createFrameBlobs();
  const agent = createPaymentAgent({
    fnn: createFnn(cfg.artistRpc),
    workerNodes: cfg.workerNodes,
    blobs,
    refs: placeholderReferences,
    maxFeeShannons: cfg.maxFeeShannons,
    price: cfg.price,
    thresholds: cfg.thresholds,
    log: (m) => log(m),
  });
  const server = createApiServer({
    payments: agent,
    references: placeholderReferences,
    refs: placeholderReferences,
    blobs,
    tokens: cfg.tokens,
    workerNodes: cfg.workerNodes,
    price: cfg.price,
    maxFeeShannons: cfg.maxFeeShannons,
    log: logger,
  });
  try {
    const address = await server.listen(cfg.port, cfg.host);
    log(`coordinator listening on ${address.address}:${address.port}`);
    return {
      address,
      async stop() {
        await server.close();
        agent.close();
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
