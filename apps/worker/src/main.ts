import { createFnn } from '@framemesh/fnn';
import { loadConfig } from './config.ts';
import { fakeRenderer } from './renderer.ts';
import { createWorker } from './worker.ts';

// Entry point: `node src/main.ts`. Importing this file (tests) starts nothing.
// ponytail: fakeRenderer until the Blender runner task lands.
if (import.meta.main) {
  const config = loadConfig();
  const worker = createWorker({
    ...config,
    fnn: createFnn(config.fnnRpc),
    renderer: fakeRenderer,
    log: (line) => console.log(`[worker ${config.worker}] ${line}`),
  });
  worker.start();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => worker.stop());
}
