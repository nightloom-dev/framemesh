import { createFnn } from '@framemesh/fnn';
import { loadConfig } from './config.ts';
import { assertBlender, createBlenderRenderer } from './blender.ts';
import { createWorker } from './worker.ts';

// Entry point: `node src/main.ts`. Importing this file (tests) starts nothing.
if (import.meta.main) {
  const config = loadConfig();
  assertBlender(config.blenderBin);
  const worker = createWorker({
    ...config,
    fnn: createFnn(config.fnnRpc),
    renderer: createBlenderRenderer({
      bin: config.blenderBin,
      scenesDir: config.scenesDir,
      coordinatorUrl: config.coordinatorUrl,
      token: config.token,
    }),
    log: (line) => console.log(`[worker ${config.worker}] ${line}`),
  });
  worker.start();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => worker.stop());
}
