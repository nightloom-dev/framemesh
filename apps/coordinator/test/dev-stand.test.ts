import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { freePort, RESERVED_PORTS, startStand } from '../scripts/dev-stand.ts';
import type { Stand, StandOptions } from '../scripts/dev-stand.ts';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const leftovers = (dir = tmpdir()) => readdirSync(dir).filter((n) => n.startsWith('framemesh-stand-'));
const env = { BLENDER_BIN: process.execPath };
const STAND_IN = fileURLToPath(new URL('./stand-in.ts', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../scripts/dev-stand.ts', import.meta.url));
const entries = { coordinator: STAND_IN, worker: STAND_IN, web: STAND_IN };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pidsOf = (file: string) => {
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number);
  } catch {
    return [];
  }
};

// every start gets an abort signal and every stand is stopped in afterEach: a start still in flight when its test ends
// (passed, failed or timed out) is aborted, which stops its children, and awaited
const starts: { abort: () => void; done: Promise<Stand | undefined> }[] = [];
const start = (o: StandOptions): Promise<Stand> => {
  const ctl = new AbortController();
  const signal = o.signal ? AbortSignal.any([o.signal, ctl.signal]) : ctl.signal;
  const p = startStand({ log: () => undefined, ...o, signal });
  starts.push({ abort: () => ctl.abort(), done: p.then((s) => s, () => undefined) });
  return p;
};
afterEach(async () => {
  const all = starts.splice(0);
  all.forEach((s) => s.abort());
  for (const s of all) await (await s.done)?.stop();
});

/** a private directory for pid files and TMPDIR of the stand under test */
const scratch = () => mkdtempSync(join(tmpdir(), 'standtest-'));

describe('dev stand: ports', () => {
  it('freePort asks again for a reserved port', async () => {
    const asked: number[] = [];
    const seq = [80, 5432, 18227, 55432, 45678];
    expect(await freePort(async () => (asked.push(seq[asked.length]!), seq[asked.length - 1]!))).toBe(45678);
    expect(asked).toHaveLength(5);
    for (const p of [80, 443, 3000, 5432, 8080, 9090, 18227, 18327, 18427, 55432, 56379]) expect(RESERVED_PORTS.has(p)).toBe(true);
  });

  it('the five fake nodes, the coordinator and the Studio take their ports from the picker, in that order', async () => {
    const free: number[] = [];
    while (free.length < 7) {
      const p = await freePort();
      if (!free.includes(p)) free.push(p);
    }
    const queue = [...free];
    const stand = await start({ workers: 0, web: true, env, entries, pickPort: async () => queue.shift()! });
    expect(Object.values(stand.rpc).map((u) => Number(new URL(u).port))).toEqual(free.slice(0, 5));
    expect(Number(new URL(stand.coordinatorUrl).port)).toBe(free[5]);
    expect(Number(new URL(stand.webUrl!).port)).toBe(free[6]);
  });

  it('a fake node whose port is taken fails the start cleanly, naming the port', async () => {
    const taken = createServer();
    await new Promise<void>((r) => taken.listen(0, '127.0.0.1', () => r()));
    const port = (taken.address() as { port: number }).port;
    const before = leftovers().length;
    try {
      await expect(start({ workers: 0, env, entries, pickPort: async () => port })).rejects.toThrow(new RegExp(`fake node artist could not listen on port ${port}`));
      expect(leftovers().length).toBe(before);
    } finally {
      await new Promise<void>((r) => taken.close(() => r()));
    }
  });
});

describe('dev stand: the start', () => {
  it('a child that prints no ready line in time fails the start and nothing is left behind', async () => {
    const before = leftovers().length;
    await expect(start({ workers: 0, env, readyTimeoutMs: 1 })).rejects.toThrow(/ready/);
    expect(leftovers().length).toBe(before);
  });

  it('a child that exits before it is ready fails the start with its name', async () => {
    const before = leftovers().length;
    await expect(start({ workers: 0, env: { BLENDER_BIN: '/nonexistent/blender' } })).rejects.toThrow(/coordinator exited \(code 1\)/);
    expect(leftovers().length).toBe(before);
  });

  it('an abort during the start stops everything and removes the directory', async () => {
    const before = leftovers().length;
    const ac = new AbortController();
    const starting = start({ workers: 0, env, signal: ac.signal });
    ac.abort();
    await expect(starting).rejects.toThrow(/aborted/);
    expect(leftovers().length).toBe(before);
  });

  // near-miss lines first: a loosened pattern takes them for the ready line and the start succeeds
  it.each([
    ['coordinator', { STANDIN_COORDINATOR: 'near' }],
    ['worker', { STANDIN_WORKER: 'near' }],
    ['web', { STANDIN_WEB: 'near' }],
  ])('only the exact ready line of the %s counts', async (_role, standIn) => {
    const dir = scratch();
    try {
      await expect(start({ workers: 1, web: true, entries, readyTimeoutMs: 500, env: { ...standIn, STANDIN_PIDFILE: join(dir, 'pids') } })).rejects.toThrow(/printed no ready line/);
      await wait(100);
      expect(pidsOf(join(dir, 'pids')).some(alive)).toBe(false);
      const ok = await start({ workers: 1, web: true, entries, env: { STANDIN_PIDFILE: join(dir, 'pids2') } });
      expect(ok.webUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['a worker, while the Studio is still starting', { STANDIN_DIE_WORKER: 'w2', STANDIN_WEB: 'near' }, /worker w2 exited on its own/],
    ['the coordinator, while the workers are still starting', { STANDIN_COORDINATOR: 'die', STANDIN_WORKER: 'near' }, /coordinator exited on its own/],
  ])('%s: a child exiting on its own fails the start at once, naming it, and stops the others', async (_name, standIn, message) => {
    const dir = scratch();
    const before = leftovers().length;
    try {
      const t0 = Date.now();
      await expect(start({ workers: 3, web: true, entries, readyTimeoutMs: 20_000, env: { ...standIn, STANDIN_PIDFILE: join(dir, 'pids') } })).rejects.toThrow(message);
      expect(Date.now() - t0).toBeLessThan(10_000); // not the ready timeout
      expect(pidsOf(join(dir, 'pids')).length).toBeGreaterThan(0);
      expect(pidsOf(join(dir, 'pids')).some(alive)).toBe(false);
      expect(leftovers().length).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a child that dies on its own after the start is logged with its name and status and reported', async () => {
    const lines: string[] = [];
    let report!: (s: string) => void;
    const seen = new Promise<string>((r) => (report = r));
    const stand = await start({ workers: 0, env, log: (l) => lines.push(l), onChildExit: (name, status) => report(`${name}: ${status}`) });
    process.kill(stand.pids[0]!, 'SIGKILL');
    expect(await seen).toBe('coordinator: signal SIGKILL');
    expect(lines.some((l) => l.includes('[stand] coordinator exited on its own (signal SIGKILL)'))).toBe(true);
  });
});

/** the command line: the script itself, with stand-in children */
describe('dev stand: the command line', () => {
  function run(standIn: Record<string, string>) {
    const dir = scratch();
    const child = spawn(process.execPath, [SCRIPT, '--no-web'], {
      env: { ...process.env, TMPDIR: dir, DEV_STAND_ENTRIES: JSON.stringify(entries), DEV_STAND_READY_MS: '20000', STANDIN_PIDFILE: join(dir, 'pids'), ...standIn },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const exit = new Promise<number | null>((r) => child.once('exit', (code) => r(code)));
    const until = async (re: RegExp) => {
      for (let i = 0; i < 400 && !re.test(out); i++) await wait(25);
      expect(out).toMatch(re);
    };
    const pids = () => pidsOf(join(dir, 'pids'));
    return { child, exit, out: () => out, until, pids, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  it('a child that dies after the start ends the stand with exit status 1 and a log line naming it', async () => {
    const r = run({ STANDIN_DIE_WORKER: 'w2', STANDIN_DIE_AFTER_MS: '1500' });
    try {
      await r.until(/stand up/);
      expect(await r.exit).toBe(1);
      expect(r.out()).toMatch(/\[stand\] worker w2 exited on its own \(code 3\)/);
      await wait(100);
      expect(r.pids().some(alive)).toBe(false);
      expect(leftovers(r.dir)).toEqual([]);
    } finally {
      r.child.kill('SIGKILL');
      r.pids().filter(alive).forEach((p) => process.kill(p, 'SIGKILL'));
      r.cleanup();
    }
  }, 30_000);

  it('SIGTERM during the start stops the children already running, removes the directory and exits', async () => {
    const r = run({ STANDIN_WORKER: 'near' }); // the workers never get ready: the start is still going on
    try {
      for (let i = 0; i < 400 && r.pids().length < 2; i++) await wait(25); // the coordinator and a worker are up
      expect(r.pids().length).toBeGreaterThan(1);
      r.child.kill('SIGTERM');
      expect(await r.exit).toBe(0);
      expect(r.pids().some(alive)).toBe(false);
      expect(leftovers(r.dir)).toEqual([]);
    } finally {
      r.child.kill('SIGKILL');
      r.pids().filter(alive).forEach((p) => process.kill(p, 'SIGKILL'));
      r.cleanup();
    }
  }, 30_000);

  it('SIGINT after the start stops everything with exit status 0 and does not report the children as crashed', async () => {
    const r = run({});
    try {
      await r.until(/stand up/);
      r.child.kill('SIGINT');
      expect(await r.exit).toBe(0);
      expect(r.out()).not.toMatch(/exited on its own/);
      expect(r.pids().some(alive)).toBe(false);
      expect(leftovers(r.dir)).toEqual([]);
    } finally {
      r.child.kill('SIGKILL');
      r.pids().filter(alive).forEach((p) => process.kill(p, 'SIGKILL'));
      r.cleanup();
    }
  }, 30_000);
});

describe('dev stand: real coordinator', () => {
  it('starts the fake Fiber nodes and the real coordinator, answers /api/health and /api/network, leaves no child', async () => {
    // BLENDER_BIN only has to be executable for the coordinator's own start check; no worker is started here
    const stand = await start({ workers: 0, env });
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
    const stand = await start({});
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
