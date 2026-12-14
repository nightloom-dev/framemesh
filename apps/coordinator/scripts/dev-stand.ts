import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPLORER_TX_URL } from '@framemesh/fnn';
import { FakeFnn, serveFnn } from '@framemesh/fnn/fixtures';
import type { Fnn } from '@framemesh/fnn';
import type { Hex, NetworkInfo, NodeRole, WorkerId } from '@framemesh/protocol';

// Local stand on 127.0.0.1, no coins, no docker: a fake Fiber network served as five JSON-RPC nodes, the real
// coordinator (src/main.ts), real worker processes (apps/worker/src/main.ts, real Blender) and, optionally, the
// Studio (vite dev server of apps/web, proxied to the coordinator). `node apps/coordinator/scripts/dev-stand.ts`.

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const WORKERS: WorkerId[] = ['w1', 'w2', 'w3'];
const ROLES: NodeRole[] = ['artist', 'hub', ...WORKERS];
/** ports this machine uses for other things: never handed out */
const BUSY = new Set([80, 443, 3000, 3306, 5432, 5678, 5679, 8080, 8443, 8787, 9090, 9093, 18227, 18327, 18427, 55432, 56379]);
export const PRICE = 100_000;

export interface StandOptions {
  /** worker processes to start (default 3; they need a real Blender) */
  workers?: number;
  /** start the Studio dev server (default false) */
  web?: boolean;
  /** BLENDER_BIN / FFMPEG_BIN for the children; default: this process's environment */
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
}

export interface Stand {
  coordinatorUrl: string;
  webUrl?: string;
  /** node RPC URL per role (the fake network) */
  rpc: Record<NodeRole, string>;
  fake: FakeFnn;
  replayDir: string;
  /** the children's pids, for checks */
  pids: number[];
  stop(): Promise<void>;
}

/** A free high port that is not on the reserved list (bind to 0, ask, release; a retry covers a reserved one). */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((res, rej) => {
      const s = createServer();
      s.once('error', rej);
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as { port: number }).port;
        s.close(() => res(p));
      });
    });
    if (!BUSY.has(port)) return port;
  }
}

function launch(name: string, args: string[], env: Record<string, string | undefined>, cwd: string, log: (l: string) => void): { child: ChildProcess; exited: Promise<void>; seen: Promise<string> } {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  let buf = '';
  const waiters: ((line: string) => void)[] = [];
  const feed = (c: Buffer) => {
    buf += c.toString();
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const l of lines) {
      log(`[${name}] ${l}`);
      waiters.forEach((w) => w(l));
    }
  };
  child.stdout!.on('data', feed);
  child.stderr!.on('data', feed);
  const seen = new Promise<string>((res, rej) => {
    waiters.push((l) => /listening|Local:|ready/i.test(l) && res(l));
    child.once('exit', (code) => rej(new Error(`${name} exited with ${code} before it was ready`)));
  });
  seen.catch(() => undefined);
  return { child, exited, seen };
}

export async function startStand(o: StandOptions = {}): Promise<Stand> {
  const log = o.log ?? ((l: string) => console.log(l));
  const nWorkers = o.workers ?? WORKERS.length;
  const dir = mkdtempSync(join(tmpdir(), 'framemesh-stand-'));
  const replayDir = join(dir, 'replay');
  mkdirSync(replayDir);

  // the fake network: artist -> hub -> w1..w3, balances big enough for many jobs
  const fake = new FakeFnn({ autoSettle: true });
  const nodes = {} as Record<NodeRole, Fnn>;
  for (const r of ROLES) nodes[r] = fake.addNode(r, r === 'hub' ? { fee_ppm: 10_000 } : {});
  fake.addChannel('artist', 'hub', { a: 100_000_000, b: 0 });
  for (const w of WORKERS) fake.addChannel('hub', w, { a: 50_000_000, b: 0 });
  const servers = await Promise.all(ROLES.map((r) => serveFnn(nodes[r])));
  const rpc = Object.fromEntries(ROLES.map((r, i) => [r, servers[i]!.url])) as Record<NodeRole, string>;

  const roleOf = new Map<Hex, NodeRole>(ROLES.map((r) => [fake.nodeId(r), r]));
  const hubChannels = await nodes.hub.list_channels();
  const network: NetworkInfo = {
    nodes: ROLES.map((role) => ({ role, node_id: fake.nodeId(role) })),
    channels: [
      // PAIRS order of the setup: artist -> hub first, then hub -> w1..w3
      ...[...hubChannels].sort((a, b) => ROLES.indexOf(roleOf.get(a.peer_node_id)!) - ROLES.indexOf(roleOf.get(b.peer_node_id)!)).map((c) => {
        const peer = roleOf.get(c.peer_node_id)!;
        const [from, to, local, remote] = peer === 'artist' ? (['artist', 'hub', c.remote_balance, c.local_balance] as const) : (['hub', peer, c.local_balance, c.remote_balance] as const);
        return { channel_id: c.channel_id, from, to, funding_tx: c.funding_tx!, capacity: local + remote, local_balance: local, remote_balance: remote, fee_ppm: c.tlc_fee_proportional_millionths, ready: true };
      }),
    ],
    hub_peers: (await nodes.hub.list_peers()).map((p) => p.node_id),
    explorer_tx_url: EXPLORER_TX_URL,
  };
  const networkJson = join(dir, 'network.json');
  writeFileSync(networkJson, JSON.stringify(network));

  const tokens = WORKERS.map((w) => `stand-token-${w}-0123456789`);
  const port = await freePort();
  const coordinatorUrl = `http://127.0.0.1:${port}`;
  const base = { ...o.env };
  const procs: ReturnType<typeof launch>[] = [];
  const stop = async () => {
    for (const p of procs.splice(0)) {
      p.child.kill('SIGINT');
      const timer = setTimeout(() => p.child.kill('SIGKILL'), 10_000);
      await p.exited;
      clearTimeout(timer);
    }
    await Promise.all(servers.map((s) => s.close()));
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const coordinator = launch('coordinator', [join(ROOT, 'apps/coordinator/src/main.ts')], {
      ...base,
      COORDINATOR_HOST: '127.0.0.1', COORDINATOR_PORT: String(port),
      ...Object.fromEntries(ROLES.map((r) => [`FNN_${r.toUpperCase()}_RPC`, rpc[r]])),
      WORKER_TOKENS: tokens.join(','), NETWORK_JSON: networkJson, PRICE_PER_FRAME_SHANNONS: String(PRICE), MAX_FEE_SHANNONS: '6000',
      SCENES_DIR: join(ROOT, 'scenes'), REPLAY_DIR: replayDir, UPLOAD_DIR: join(dir, 'uploads'),
    }, ROOT, log);
    procs.push(coordinator);
    await coordinator.seen;
    for (const w of WORKERS.slice(0, nWorkers)) {
      procs.push(launch(`worker ${w}`, [join(ROOT, 'apps/worker/src/main.ts')], {
        ...base,
        WORKER_ID: w, WORKER_TOKEN: tokens[WORKERS.indexOf(w)], COORDINATOR_URL: coordinatorUrl, PRICE_PER_FRAME_SHANNONS: String(PRICE),
        SCENES_DIR: join(ROOT, 'scenes'), [`FNN_${w.toUpperCase()}_RPC`]: rpc[w],
      }, ROOT, log));
    }
    let webUrl: string | undefined;
    if (o.web) {
      const webPort = await freePort();
      const web = launch('web', [join(ROOT, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { ...base, COORDINATOR_URL: coordinatorUrl }, join(ROOT, 'apps/web'), log);
      procs.push(web);
      await web.seen;
      webUrl = `http://127.0.0.1:${webPort}`;
    }
    return { coordinatorUrl, webUrl, rpc, fake, replayDir, pids: procs.map((p) => p.child.pid!), stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

if (import.meta.main) {
  const stand = await startStand({ web: !process.argv.includes('--no-web') });
  console.log(`stand up: coordinator ${stand.coordinatorUrl}${stand.webUrl ? `, Studio ${stand.webUrl}` : ''}; Ctrl-C stops everything`);
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, () => {
      if (stopping) return;
      stopping = true;
      stand.stop().then(() => process.exit(0), () => process.exit(1));
    });
  }
}
