// `register-workers`: one Stake Cell per worker (SPEC 7.1). Reads configuration only from the environment (config.ts).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertNetworkInfo } from '@framemesh/fnn';
import type { Hex, NetworkInfo } from '@framemesh/protocol';
import { loadL1Config, WORKER_IDS } from '../config.ts';
import { createCccL1 } from './ccc-client.ts';
import { registerWorkers } from './stake.ts';
import type { StakeWorker } from './stake.ts';

type Env = Record<string, string | undefined>;

/**
 * WORKERS_FILE: JSON `{"w1": {"address": "ckt1...", "hw_profile": "text"}, "w2": ..., "w3": ...}`: the worker's CKB address
 * (public) and a short hardware description. The node ids come from NETWORK_JSON, the same file the coordinator reads.
 */
export function loadStakeWorkers(env: Env, readFile: (p: string) => string = (p) => readFileSync(p, 'utf8')): StakeWorker[] {
  const need = (name: string) => env[name]?.trim() || (() => { throw new Error(`environment variable ${name} is missing`); })();
  const fileOf = <T>(name: string): T => {
    try {
      return JSON.parse(readFile(need(name))) as T;
    } catch {
      throw new Error(`environment variable ${name} must name a readable JSON file`);
    }
  };
  const network = fileOf<NetworkInfo>('NETWORK_JSON');
  assertNetworkInfo(network);
  const file = fileOf<Record<string, { address?: unknown; hw_profile?: unknown } | undefined>>('WORKERS_FILE');
  return WORKER_IDS.map((worker) => {
    const e = file[worker];
    const node = network.nodes.find((n) => n.role === worker);
    if (!node || typeof e?.address !== 'string' || !/^ckt1[a-z0-9]{20,}$/.test(e.address) || typeof e.hw_profile !== 'string') {
      throw new Error(`WORKERS_FILE: ${worker} needs a ckt1 address and a hw_profile string, and NETWORK_JSON needs its node`);
    }
    return { worker, address: e.address, fnn_node_id: node.node_id.toLowerCase() as Hex, hw_profile: e.hw_profile };
  });
}

export async function main(env: Env = process.env, out: (line: string) => void = console.log): Promise<void> {
  const cfg = loadL1Config(env);
  if (!cfg) throw new Error('environment variable COORDINATOR_CKB_KEY_FILE is missing: the stake cells are paid by the coordinator key');
  const workers = loadStakeWorkers(env);
  const results = await registerWorkers({
    l1: createCccL1({ rpcUrl: cfg.rpcUrl, keyFile: cfg.keyFile }),
    workers,
    stakeShannons: cfg.stakeShannons,
    stateFile: join(cfg.stateDir, 'stake-state.json'),
    pollIntervalMs: cfg.pollIntervalMs,
    pollLimitMs: cfg.pollLimitMs,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    log: out,
  });
  for (const r of results) out(`${r.worker}: ${r.outcome}${r.tx_hash ? ` ${r.tx_hash}` : ''}`);
}
