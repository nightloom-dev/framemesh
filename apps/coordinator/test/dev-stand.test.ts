import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { assertPudgeNodes, freePort, realRpcFromEnv, RESERVED_PORTS, startStand } from '../scripts/dev-stand.ts';
import { FakeFnn, serveFnn } from '@framemesh/fnn/fixtures';
import type { NodeRole } from '@framemesh/protocol';
import type { Stand, StandOptions } from '../scripts/dev-stand.ts';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The stand makes its directory in the system temporary directory and the tests count `framemesh-stand-*` there. Another run
// of this file (a second verify, another checkout) adds and removes such directories at the same time, so the count moves for
// no fault of the stand. This file gives every stand its own temporary directory.
const ownTmp = mkdtempSync(join(tmpdir(), 'dev-stand-test-'));
afterAll(() => rmSync(ownTmp, { recursive: true, force: true }));
const leftovers = (dir = ownTmp) => readdirSync(dir).filter((n) => n.startsWith('framemesh-stand-'));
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
  const p = startStand({ log: () => undefined, tmpDir: ownTmp, ...o, signal });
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

  it('the error of a child that exits before it is ready carries its last output line (colours removed, 200 characters)', async () => {
    const dir = scratch();
    try {
      const err = await start({ workers: 0, entries, env: { STANDIN_COORDINATOR: 'diemsg', STANDIN_PIDFILE: join(dir, 'pids') } }).then(() => undefined, (e: Error) => e);
      expect(err?.message).toBe(`coordinator exited (code 1) before it was ready: boom: ${'x'.repeat(200 - 'boom: '.length)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a coordinator whose port was taken is started once more on a newly picked port, and nothing leaks', async () => {
    const dir = scratch();
    try {
      const picked: number[] = [];
      const stand = await start({ workers: 0, entries, env: { STANDIN_COORDINATOR: 'busyonce', STANDIN_PIDFILE: join(dir, 'pids') }, pickPort: async () => {
        const p = await freePort();
        picked.push(p);
        return p;
      } });
      expect(picked).toHaveLength(7); // five fake nodes, the coordinator, its second port
      expect(Number(new URL(stand.coordinatorUrl).port)).toBe(picked[6]);
      const pids = pidsOf(join(dir, 'pids'));
      expect(pids).toHaveLength(2);
      expect(stand.pids).toEqual([pids[1]]);
      expect(alive(pids[0]!)).toBe(false);
      await stand.stop();
      expect(pids.some(alive)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a second taken port is reported, an early exit for another cause is not retried', async () => {
    const dir = scratch();
    try {
      await expect(start({ workers: 0, entries, env: { STANDIN_COORDINATOR: 'busy', STANDIN_PIDFILE: join(dir, 'pids') } })).rejects.toThrow(/coordinator exited \(code 1\) before it was ready: Error: listen EADDRINUSE: address already in use 127\.0\.0\.1:\d+$/);
      expect(pidsOf(join(dir, 'pids'))).toHaveLength(2);
      await expect(start({ workers: 0, entries, env: { STANDIN_COORDINATOR: 'diemsg', STANDIN_PIDFILE: join(dir, 'pids2') } })).rejects.toThrow(/boom/);
      expect(pidsOf(join(dir, 'pids2'))).toHaveLength(1);
      expect(pidsOf(join(dir, 'pids')).some(alive)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the Studio gets the same retry', async () => {
    const dir = scratch();
    try {
      const stand = await start({ workers: 0, web: true, entries, env: { STANDIN_WEB: 'busyonce', STANDIN_PIDFILE: join(dir, 'pids') } });
      expect(stand.webUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(stand.pids).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
    const stand = await start({ workers: 0, env, log: (l) => lines.push(l), onChildExit: (name, status) => report(`${name}: ${status}`) }).catch((e: Error) => {
      throw new Error(`${e.message}\nthe stand's output:\n${lines.join('\n')}`, { cause: e });
    });
    process.kill(stand.pids[0]!, 'SIGKILL');
    expect(await seen).toBe('coordinator: signal SIGKILL');
    expect(lines.some((l) => l.includes('[stand] coordinator exited on its own (signal SIGKILL)')), `output of the stand:\n${lines.join('\n')}`).toBe(true);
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
      const net = (await (await fetch(`${stand.coordinatorUrl}/api/network`)).json()) as { channels: { ready: boolean; local_balance: number }[]; simulated?: boolean };
      expect(net.simulated).toBe(true); // the fake network says so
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

describe('dev stand: real nodes', () => {
  const ROLES5: NodeRole[] = ['artist', 'hub', 'w1', 'w2', 'w3'];
  const envOf = (roles: NodeRole[]) => Object.fromEntries(roles.map((r) => [`FNN_${r.toUpperCase()}_RPC`, `http://127.0.0.1:1${ROLES5.indexOf(r)}`]));

  it('real-node mode is chosen from the environment: all five URLs = real, none = simulated, some = an error naming the rest', () => {
    expect(realRpcFromEnv({})).toBeUndefined();
    expect(realRpcFromEnv({ FNN_HUB_RPC: '  ' })).toBeUndefined();
    expect(realRpcFromEnv(envOf(ROLES5))).toEqual(Object.fromEntries(ROLES5.map((r, i) => [r, `http://127.0.0.1:1${i}`])));
    expect(() => realRpcFromEnv(envOf(['artist', 'hub']))).toThrow(/missing: FNN_W1_RPC, FNN_W2_RPC, FNN_W3_RPC/);
  });

  /** five fake nodes served on free ports; `other` answers a chain hash that is not Pudge */
  async function serve(other?: NodeRole) {
    const fake = new FakeFnn();
    const servers: { url: string; close(): Promise<void> }[] = [];
    const rpc = {} as Record<NodeRole, string>;
    for (const r of ROLES5) {
      const n = fake.addNode(r);
      const node = r === other ? { ...n, node_info: async () => ({ ...(await n.node_info()), chain_hash: `0x${'77'.repeat(32)}` as const }) } : n;
      const srv = await serveFnn(node, await freePort());
      servers.push(srv);
      rpc[r] = srv.url;
    }
    return { rpc, close: () => Promise.all(servers.map((s) => s.close())) };
  }

  it('the Pudge guard passes five Pudge nodes and refuses one node on another chain, naming it', async () => {
    const ok = await serve();
    const bad = await serve('w2');
    try {
      await expect(assertPudgeNodes(ok.rpc)).resolves.toBeUndefined();
      await expect(assertPudgeNodes(bad.rpc)).rejects.toThrow(/node w2 is not on the CKB test network \(Pudge\); nothing was started/);
    } finally {
      await ok.close();
      await bad.close();
    }
  });

  it('a node that does not answer is a refusal too', async () => {
    const s = await serve();
    await s.close();
    await expect(assertPudgeNodes(s.rpc)).rejects.toThrow(/did not answer node_info/);
  });

  it('a non-Pudge node stops the start before the network file is read, any port or child (no pids; the temp directory is removed)', async () => {
    const bad = await serve('hub');
    const dir = scratch();
    const pidfile = join(dir, 'pids');
    try {
      const sim = await start({ workers: 0, env, entries });
      const before = leftovers().length;
      const file = join(dir, 'network.json');
      writeFileSync(file, JSON.stringify({ ...sim.network, simulated: undefined })); // a valid file: only the chain check can refuse the start
      await expect(start({ realRpc: bad.rpc, networkJson: file, workers: 3, web: true, env: { ...env, STANDIN_PIDFILE: pidfile }, entries })).rejects.toThrow(/node hub is not on the CKB test network/);
      expect(pidsOf(pidfile)).toEqual([]);
      expect(leftovers().length).toBe(before); // the stand's temp directory is gone too
    } finally {
      await bad.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('real nodes need the network file', async () => {
    const ok = await serve();
    try {
      await expect(start({ realRpc: ok.rpc, workers: 0, env, entries })).rejects.toThrow(/NETWORK_JSON/);
    } finally {
      await ok.close();
    }
  });

  it('the simulated stand writes simulated: true; a real-node stand takes the file as it is and refuses one that says simulated', async () => {
    const sim = await start({ workers: 0, env, entries });
    expect(sim.network.simulated).toBe(true);
    expect(sim.fake).toBeDefined();
    const ok = await serve();
    const dir = scratch();
    try {
      const file = join(dir, 'network.json');
      writeFileSync(file, JSON.stringify({ ...sim.network, simulated: undefined }));
      const real = await start({ realRpc: ok.rpc, networkJson: file, workers: 0, env, entries });
      expect(real.network.simulated).toBeUndefined();
      expect(real.fake).toBeUndefined();
      expect(real.rpc).toEqual(ok.rpc);
      writeFileSync(file, JSON.stringify(sim.network));
      await expect(start({ realRpc: ok.rpc, networkJson: file, workers: 0, env, entries })).rejects.toThrow(/simulated/);
    } finally {
      await ok.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
