import { describe, expect, it } from 'vitest';
import { startStand } from '../scripts/dev-stand.ts';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('dev stand', () => {
  it('starts the fake Fiber nodes and the real coordinator, answers /api/health and /api/network, leaves no child', async () => {
    // BLENDER_BIN only has to be executable for the coordinator's own start check; no worker is started here
    const stand = await startStand({ workers: 0, env: { BLENDER_BIN: process.execPath }, log: () => undefined });
    try {
      const health = (await (await fetch(`${stand.coordinatorUrl}/api/health`)).json()) as { checks: Record<string, { ok: boolean }> };
      // five nodes answer through the RPC shim, four channels are found ready with balances; only the workers are missing
      for (const r of ['artist', 'hub', 'w1', 'w2', 'w3']) expect(health.checks[`node_${r}`]?.ok).toBe(true);
      for (const c of ['artist_hub', 'hub_w1', 'hub_w2', 'hub_w3']) {
        expect(health.checks[`channel_${c}`]?.ok).toBe(true);
        expect(health.checks[`balance_${c}`]?.ok).toBe(true);
      }
      expect(health.checks.worker_w1?.ok).toBe(false);
      const net = (await (await fetch(`${stand.coordinatorUrl}/api/network`)).json()) as { channels: { ready: boolean; local_balance: number }[] };
      expect(net.channels.map((c) => c.ready)).toEqual([true, true, true, true]);
    } finally {
      await stand.stop();
    }
    expect(stand.pids.some(alive)).toBe(false);
  }, 30_000);
});

// Live: real workers with a real Blender (BLENDER_BIN) against the real coordinator over the fake Fiber network.
describe.skipIf(!process.env.BLENDER_BIN)('dev stand with real workers', () => {
  it('a 3-frame job reaches done and its output downloads', async () => {
    const stand = await startStand({ log: () => undefined });
    try {
      for (let i = 0; i < 60 && !((await (await fetch(`${stand.coordinatorUrl}/api/health`)).json()) as { ok: boolean }).ok; i++) await new Promise((r) => setTimeout(r, 500));
      const created = await fetch(`${stand.coordinatorUrl}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 3 }) });
      const { job_id } = (await created.json()) as { job_id: string };
      let status = '';
      for (let i = 0; i < 120 && status !== 'done'; i++) {
        status = ((await (await fetch(`${stand.coordinatorUrl}/api/jobs/${job_id}`)).json()) as { status: string }).status;
        await new Promise((r) => setTimeout(r, 1000));
      }
      expect(status).toBe('done');
      expect((await fetch(`${stand.coordinatorUrl}/api/jobs/${job_id}/output.zip`)).status).toBe(200);
    } finally {
      await stand.stop();
    }
    expect(stand.pids.some(alive)).toBe(false);
  }, 180_000);
});
