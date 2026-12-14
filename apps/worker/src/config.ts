import { WORKER_IDS } from '@framemesh/protocol';
import type { Shannons, WorkerId } from '@framemesh/protocol';

export interface WorkerConfig {
  worker: WorkerId;
  token: string;
  /** HTTP base of the coordinator, e.g. http://coordinator:8080 (the worker WebSocket is derived from it). */
  coordinatorUrl: string;
  /** JSON-RPC URL of this worker's own Fiber node. */
  fnnRpc: string;
  price: Shannons;
  /** Path to the Blender binary (BLENDER_BIN). */
  blenderBin: string;
  /** Directory with the demo scenes (SCENES_DIR). */
  scenesDir: string;
}

/** All environment reads of the worker live here. Errors name the variable, never its value. */
export function loadConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  const need = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`missing environment variable ${name}`);
    return v;
  };
  const worker = need('WORKER_ID').toLowerCase();
  if (!(WORKER_IDS as readonly string[]).includes(worker)) throw new Error('WORKER_ID must be one of w1, w2, w3');
  const coordinatorUrl = need('COORDINATOR_URL');
  if (!/^https?:\/\/[^\s/]+/.test(coordinatorUrl)) throw new Error('COORDINATOR_URL must be an http(s) URL');
  const price = Number(need('PRICE_PER_FRAME_SHANNONS'));
  if (!Number.isSafeInteger(price) || price <= 0) throw new Error('PRICE_PER_FRAME_SHANNONS must be a positive integer');
  return {
    worker: worker as WorkerId,
    token: need('WORKER_TOKEN'), // an empty value fails in need(): names the variable, never the value
    coordinatorUrl,
    fnnRpc: need(`FNN_${worker.toUpperCase()}_RPC`),
    price,
    blenderBin: need('BLENDER_BIN'),
    scenesDir: env.SCENES_DIR?.trim() || '/opt/framemesh/scenes',
  };
}
