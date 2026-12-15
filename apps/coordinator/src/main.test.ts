import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { RebalanceConfig, RebalanceReport } from '@framemesh/fnn';
import type { RebalanceTimerOptions } from './rebalance-timer.ts';
import type { ReplayOptions } from './replay.ts';

// What main.ts wires from the environment, checked where it wires it: the replay variables reach the recorder; the
// rebalance timer gets the interval, the core's job state, the health threshold, HUB_FEE_PPM and the coordinator's nodes.
const seen: ReplayOptions[] = [];
vi.mock('./replay.ts', async (orig) => {
  const real = await orig<typeof import('./replay.ts')>();
  return { ...real, createReplayRecorder: (o: ReplayOptions) => (seen.push(o), real.createReplayRecorder(o)) };
});
const timers: { o: RebalanceTimerOptions; stops: number }[] = [];
vi.mock('./rebalance-timer.ts', async (orig) => {
  const real = await orig<typeof import('./rebalance-timer.ts')>();
  return {
    ...real,
    createRebalanceTimer: (o: RebalanceTimerOptions) => {
      const t = real.createRebalanceTimer(o);
      const rec = { o, stops: 0 };
      timers.push(rec);
      return { stop: () => (rec.stops++, t.stop()) };
    },
  };
});
// the pass itself moves money on the nodes: here only its arguments are recorded
const passes: RebalanceConfig[] = [];
vi.mock('@framemesh/fnn', async (orig) => {
  const real = await orig<typeof import('@framemesh/fnn')>();
  return { ...real, rebalance: async (c: RebalanceConfig): Promise<RebalanceReport> => (passes.push(c), { needed: false, artist_before: 0, artist_after: 0, workers: [] }) };
});
const { start } = await import('./main.ts');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const hex = (n: number, bytes: number) => `0x${n.toString(16).padStart(2, '0').repeat(bytes)}`;
const ROLES = ['artist', 'hub', 'w1', 'w2', 'w3'];

/** a minimal valid environment: a fake blender, a scenes directory, a network file, unreachable node URLs */
function stand() {
  const dir = mkdtempSync(join(tmpdir(), 'main-'));
  dirs.push(dir);
  const bin = join(dir, 'blender');
  writeFileSync(bin, '#!/bin/sh\n');
  chmodSync(bin, 0o755);
  mkdirSync(join(dir, 'scenes'));
  const net = join(dir, 'net.json');
  writeFileSync(
    net,
    JSON.stringify({
      nodes: ROLES.map((role, i) => ({ role, node_id: `0x02${(i + 1).toString(16).padStart(2, '0').repeat(32)}` })),
      channels: [['artist', 'hub'], ['hub', 'w1'], ['hub', 'w2'], ['hub', 'w3']].map(([from, to], i) => ({ channel_id: hex(0x50 + i, 32), from, to, funding_tx: hex(0x60 + i, 32), capacity: 10, local_balance: 5, remote_balance: 5, fee_ppm: 0, ready: true })),
      hub_peers: [],
      explorer_tx_url: 'https://x/{tx}',
    }),
  );
  const env = {
    FNN_ARTIST_RPC: 'http://127.0.0.1:1',
    FNN_HUB_RPC: 'http://127.0.0.1:2',
    FNN_W1_RPC: 'http://127.0.0.1:3',
    FNN_W2_RPC: 'http://127.0.0.1:4',
    FNN_W3_RPC: 'http://127.0.0.1:5',
    WORKER_TOKENS: 'aaaaaaaaaaaaaaaa,bbbbbbbbbbbbbbbb,cccccccccccccccc',
    NETWORK_JSON: net,
    PRICE_PER_FRAME_SHANNONS: '15000000',
    MAX_FEE_SHANNONS: '800000',
    SCENES_DIR: join(dir, 'scenes'),
    BLENDER_BIN: bin,
    COORDINATOR_HOST: '127.0.0.1',
    COORDINATOR_PORT: '0',
  };
  return { dir, env };
}

it('start() hands REPLAY_JOB_MAX_MB, REPLAY_MAX_MB and REPLAY_TAIL_MAX_MS to the recorder, and nothing when REPLAY_DIR is empty', async () => {
  const { dir, env } = stand();
  const run = await start({ ...env, REPLAY_DIR: join(dir, 'replays'), REPLAY_JOB_MAX_MB: '7', REPLAY_MAX_MB: '50', REPLAY_TAIL_MAX_MS: '4321' }, () => {});
  await run.stop();
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({ dir: join(dir, 'replays'), jobMaxBytes: 7 * 1048576, totalMaxBytes: 50 * 1048576, tailMaxMs: 4321 });
  await (await start(env, () => {})).stop();
  expect(seen).toHaveLength(1);
});

it('start() wires the rebalance timer: interval, busy while a job is live, the health threshold, HUB_FEE_PPM, its nodes; stop() stops it', async () => {
  const { env } = stand();
  const run = await start({ ...env, REBALANCE_INTERVAL_MS: '60000', HUB_FEE_PPM: '1234', ARTIST_MIN_BALANCE_SHANNONS: '777', HUB_WORKER_MIN_BALANCE_SHANNONS: '888' }, () => {});
  const t = timers.at(-1)!;
  try {
    expect(t.o.intervalMs).toBe(60_000);
    expect(t.o.busy()).toBe(false);
    await t.o.run();
    expect(passes).toHaveLength(1);
    expect(Object.keys(passes[0]!).sort()).toEqual(['hubFeePpm', 'minBalance', 'nodes']); // no dry run, no force
    expect(passes[0]).toMatchObject({ minBalance: 777, hubFeePpm: 1234 });
    expect(Object.keys(passes[0]!.nodes).sort()).toEqual([...ROLES].sort());
    const res = await fetch(`http://127.0.0.1:${run.address.port}/api/jobs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }),
    });
    expect(res.status).toBe(200);
    expect(t.o.busy()).toBe(true); // the core's own job state, not a copy
  } finally {
    await run.stop();
  }
  expect(t.stops).toBe(1);
});
