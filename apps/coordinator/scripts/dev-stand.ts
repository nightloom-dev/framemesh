import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFnn, EXPLORER_TX_URL, PUDGE_CHAIN_HASH } from '@framemesh/fnn';
import { FakeFnn, serveFnn } from '@framemesh/fnn/fixtures';
import type { Fnn } from '@framemesh/fnn';
import { WORKER_IDS } from '@framemesh/protocol';
import type { Hex, NetworkInfo, NodeRole } from '@framemesh/protocol';

// Local stand on 127.0.0.1, no docker: a fake Fiber network served as five JSON-RPC nodes (default, no coins), the real
// coordinator (src/main.ts), real worker processes (apps/worker/src/main.ts, real Blender) and, optionally, the
// Studio (vite dev server of apps/web, proxied to the coordinator). `node apps/coordinator/scripts/dev-stand.ts`.
// Real nodes: with FNN_{ARTIST,HUB,W1,W2,W3}_RPC set (all five) the stand uses those nodes instead of the fake network
// and needs NETWORK_JSON (written by `npm run setup-channels`); every node must be on Pudge before anything starts.

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const WORKERS = WORKER_IDS;
const ROLES: NodeRole[] = ['artist', 'hub', ...WORKERS];
/** ports this machine uses for other things: never handed out */
export const RESERVED_PORTS = new Set([80, 443, 3000, 3306, 5432, 5678, 5679, 8080, 8443, 8787, 9090, 9093, 18227, 18327, 18427, 18527, 18627, 55432, 56379]);
export const PRICE = 100_000;

const RPC_ENV = ROLES.map((r) => `FNN_${r.toUpperCase()}_RPC`);

/** Real-node mode from the environment: all five FNN_*_RPC set = their URLs; none = undefined (the fake network); some = an error. */
export function realRpcFromEnv(env: Record<string, string | undefined>): Record<NodeRole, string> | undefined {
  const set = RPC_ENV.filter((k) => env[k]?.trim());
  if (set.length === 0) return undefined;
  if (set.length < ROLES.length) throw new Error(`real nodes need all five of ${RPC_ENV.join(', ')}; missing: ${RPC_ENV.filter((k) => !set.includes(k)).join(', ')}`);
  return Object.fromEntries(ROLES.map((r) => [r, env[`FNN_${r.toUpperCase()}_RPC`]!.trim()])) as Record<NodeRole, string>;
}

/** Pudge only: throws unless every node answers `node_info` with the Pudge genesis as its chain hash. Runs before any process starts. */
export async function assertPudgeNodes(rpc: Record<NodeRole, string>, fetchImpl?: typeof fetch): Promise<void> {
  for (const r of ROLES) {
    let hash: string;
    try {
      hash = (await createFnn(rpc[r], { fetch: fetchImpl }).node_info()).chain_hash;
    } catch (e) {
      throw new Error(`node ${r} did not answer node_info: ${e instanceof Error ? e.message : 'error'}; nothing was started`, { cause: e });
    }
    if (hash.toLowerCase() !== PUDGE_CHAIN_HASH) throw new Error(`node ${r} is not on the CKB test network (Pudge); nothing was started`);
  }
}

export interface StandOptions {
  /** real nodes (see `realRpcFromEnv`) instead of the fake network; `networkJson` is then required */
  realRpc?: Record<NodeRole, string>;
  /** path of the network file written by setup-channels (real nodes only) */
  networkJson?: string;
  /** worker processes to start (default 3; they need a real Blender) */
  workers?: number;
  /** start the Studio dev server (default false) */
  web?: boolean;
  /** BLENDER_BIN / FFMPEG_BIN for the children; default: this process's environment */
  env?: Record<string, string | undefined>;
  log?: (line: string) => void;
  /** aborting it during the start stops every child and removes the temporary directory, then the start rejects */
  signal?: AbortSignal;
  /** a child may take this long to print its ready line (default 60 s) */
  readyTimeoutMs?: number;
  /** where the kernel's free port comes from (tests); `freePort` still drops the reserved ones */
  pickPort?: () => Promise<number>;
  /** scripts that run in place of the real coordinator, worker and Studio (tests use stand-in children) */
  entries?: { coordinator?: string; worker?: string; web?: string };
  /** where the stand makes its temporary directory (default: the system one; tests use a private one) */
  tmpDir?: string;
  /** a child exited on its own after the start (already logged with its status); the caller decides, the CLI stops with exit 1 */
  onChildExit?: (name: string, status: string) => void;
}

export interface Stand {
  coordinatorUrl: string;
  webUrl?: string;
  /** node RPC URL per role (the fake network, or the real nodes) */
  rpc: Record<NodeRole, string>;
  /** the fake network; undefined with real nodes */
  fake?: FakeFnn;
  /** what the coordinator reads as its network file; `simulated: true` exactly when the nodes are the fake network */
  network: NetworkInfo;
  replayDir: string;
  /** the children's pids, for checks */
  pids: number[];
  stop(): Promise<void>;
}

const kernelPort = () =>
  new Promise<number>((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => res(p));
    });
  });

/** A free high port that is not on the reserved list (the pick is released at once; a reserved one is asked again). */
export async function freePort(pick: () => Promise<number> = kernelPort): Promise<number> {
  for (;;) {
    const port = await pick();
    if (!RESERVED_PORTS.has(port)) return port;
  }
}

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;]*m`, 'g');

/** `ready` must match one whole output line (colour codes removed); no match within `timeoutMs` or an exit first = the start fails. */
function launch(name: string, args: string[], env: Record<string, string | undefined>, cwd: string, log: (l: string) => void, ready: RegExp, timeoutMs: number, onExit: (status: string) => void): { child: ChildProcess; exited: Promise<void>; seen: Promise<string>; lines: string[] } {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<void>((r) => child.once('exit', () => r()));
  let buf = '';
  const lines: string[] = []; // every non-empty output line, colour codes removed
  const waiters: ((line: string) => void)[] = [];
  const feed = (c: Buffer) => {
    buf += c.toString();
    const got = buf.split('\n');
    buf = got.pop() ?? '';
    for (const l of got) {
      log(`[${name}] ${l}`);
      const clean = l.replace(ANSI, '').trim();
      if (clean) lines.push(clean);
      waiters.forEach((w) => w(clean));
    }
  };
  child.stdout!.on('data', feed);
  child.stderr!.on('data', feed);
  const status = (code: number | null, sig: NodeJS.Signals | null) => (sig ? `signal ${sig}` : `code ${code}`);
  const seen = new Promise<string>((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`${name} printed no ready line in ${timeoutMs} ms`)), timeoutMs);
    waiters.push((l) => ready.test(l) && (clearTimeout(timer), res(l)));
    child.once('exit', (code, sig) => {
      clearTimeout(timer);
      // the cause, when the child said one: a crash of Node ends with its version line, the error line is above it
      const said = (lines.findLast((l) => /^\w*Error\b/.test(l)) ?? lines.at(-1))?.slice(0, 200);
      rej(new Error(`${name} exited (${status(code, sig)}) before it was ready${said ? `: ${said}` : ''}`));
    });
  });
  seen.catch(() => undefined);
  child.once('exit', (code, sig) => onExit(status(code, sig)));
  return { child, exited, seen, lines };
}

export async function startStand(o: StandOptions = {}): Promise<Stand> {
  const log = o.log ?? ((l: string) => console.log(l));
  const nWorkers = o.workers ?? WORKERS.length;
  const dir = mkdtempSync(join(o.tmpDir ?? tmpdir(), 'framemesh-stand-'));
  const replayDir = join(dir, 'replay');
  const servers: { close(): Promise<void> }[] = [];
  const procs: ReturnType<typeof launch>[] = [];
  let stopping = false;
  let started = false;
  const stop = async () => {
    stopping = true;
    for (const p of procs.splice(0)) {
      p.child.kill('SIGINT');
      const timer = setTimeout(() => p.child.kill('SIGKILL'), 10_000);
      await p.exited;
      clearTimeout(timer);
    }
    await Promise.all(servers.splice(0).map((s) => s.close()));
    rmSync(dir, { recursive: true, force: true });
  };
  // from here on every exit path, a failure or an abort included, goes through stop()
  const aborted = new Promise<never>((_, rej) => o.signal?.addEventListener('abort', () => rej(new Error('stand start aborted')), { once: true }));
  aborted.catch(() => undefined);
  // a child that exits on its own at any moment of the start fails the start at once
  let childDied: (e: Error) => void = () => undefined;
  const died = new Promise<never>((_, rej) => (childDied = rej));
  died.catch(() => undefined);
  const step = <T>(p: Promise<T>): Promise<T> => Promise.race([p, aborted, died]);
  const pick = () => freePort(o.pickPort);
  try {
    if (o.realRpc) await step(assertPudgeNodes(o.realRpc)); // after the temp directory (stop() removes it), before the network file, the ports and every child
    mkdirSync(replayDir);

    let fake: FakeFnn | undefined;
    let rpc: Record<NodeRole, string>;
    let network: NetworkInfo;
    let networkJson: string;
    if (o.realRpc) {
      if (!o.networkJson) throw new Error('real nodes need NETWORK_JSON (run npm run setup-channels first)');
      rpc = o.realRpc;
      networkJson = o.networkJson;
      network = JSON.parse(readFileSync(networkJson, 'utf8')) as NetworkInfo;
      if (network.simulated) throw new Error('NETWORK_JSON says simulated: it is not the network file of real nodes');
    } else {
      fake = new FakeFnn({ autoSettle: true });
      // the fake network: artist -> hub -> w1..w3, balances big enough for many jobs
      const nodes = {} as Record<NodeRole, Fnn>;
      for (const r of ROLES) nodes[r] = fake!.addNode(r, r === 'hub' ? { fee_ppm: 10_000 } : {});
      fake!.addChannel('artist', 'hub', { a: 100_000_000, b: 0 });
      for (const w of WORKERS) fake!.addChannel('hub', w, { a: 50_000_000, b: 0 });
      // one port after the other from freePort(): the kernel's own pick could be a port another service here owns
      rpc = {} as Record<NodeRole, string>;
      for (const r of ROLES) {
        const nodePort = await pick();
        const srv = await serveFnn(nodes[r], nodePort).catch((e: unknown) => {
          throw new Error(`fake node ${r} could not listen on port ${nodePort}: ${e instanceof Error ? e.message : 'error'}`);
        });
        servers.push(srv);
        rpc[r] = srv.url;
      }

      const roleOf = new Map<Hex, NodeRole>(ROLES.map((r) => [fake!.nodeId(r), r]));
      const hubChannels = await nodes.hub.list_channels();
      network = {
        nodes: ROLES.map((role) => ({ role, node_id: fake!.nodeId(role) })),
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
        simulated: true,
      };
      networkJson = join(dir, 'network.json');
      writeFileSync(networkJson, JSON.stringify(network));
    }

    const tokens = WORKERS.map((w) => `stand-token-${w}-0123456789`);
    const base = { ...o.env };
    const readyMs = o.readyTimeoutMs ?? 60_000;
    const exitHandler = (name: string) => (status: string) => {
      if (stopping) return;
      log(`[stand] ${name} exited on its own (${status})`);
      if (started) o.onChildExit?.(name, status);
      else childDied(new Error(`${name} exited on its own (${status}) during the start`));
    };
    // The picked port is free only until the child binds it. A child that exits before it is ready with the port taken
    // (EADDRINUSE; vite --strictPort says "already in use") is started once more on a newly picked port; any other exit fails.
    const onFreePort = async (name: string, make: (port: number, onExit: (status: string) => void) => ReturnType<typeof launch>) => {
      for (let retried = false; ; retried = true) {
        const port = await pick();
        let settled = false;
        const p = make(port, (status) => settled && exitHandler(name)(status)); // before it is ready the failed `seen` reports the exit
        procs.push(p);
        try {
          await step(p.seen);
          settled = true;
          return { port, p };
        } catch (e) {
          if (retried || !(e instanceof Error) || !e.message.includes('before it was ready') || !p.lines.some((l) => /EADDRINUSE|already in use/i.test(l))) throw e;
          procs.splice(procs.indexOf(p), 1); // it has exited
          log(`[stand] ${name}: port ${port} was taken, starting it again on another`);
        }
      }
    };
    const { port } = await onFreePort('coordinator', (port, onExit) => launch('coordinator', [o.entries?.coordinator ?? join(ROOT, 'apps/coordinator/src/main.ts')], {
      ...base,
      COORDINATOR_HOST: '127.0.0.1', COORDINATOR_PORT: String(port),
      ...Object.fromEntries(ROLES.map((r) => [`FNN_${r.toUpperCase()}_RPC`, rpc[r]])),
      WORKER_TOKENS: tokens.join(','), NETWORK_JSON: networkJson, PRICE_PER_FRAME_SHANNONS: String(PRICE), MAX_FEE_SHANNONS: '6000',
      SCENES_DIR: join(ROOT, 'scenes'), REPLAY_DIR: replayDir, UPLOAD_DIR: join(dir, 'uploads'),
    }, ROOT, log, new RegExp(`^coordinator listening on 127\\.0\\.0\\.1:${port}$`), readyMs, onExit));
    const coordinatorUrl = `http://127.0.0.1:${port}`;
    const workerProcs = WORKERS.slice(0, nWorkers).map((w) => {
      const p = launch(`worker ${w}`, [o.entries?.worker ?? join(ROOT, 'apps/worker/src/main.ts')], {
        ...base,
        WORKER_ID: w, WORKER_TOKEN: tokens[WORKERS.indexOf(w)], COORDINATOR_URL: coordinatorUrl, PRICE_PER_FRAME_SHANNONS: String(PRICE),
        SCENES_DIR: join(ROOT, 'scenes'), [`FNN_${w.toUpperCase()}_RPC`]: rpc[w],
      }, ROOT, log, /^\[worker w\d\] connected, hello sent$/, readyMs, exitHandler(`worker ${w}`));
      procs.push(p);
      return p;
    });
    await step(Promise.all(workerProcs.map((p) => p.seen)));
    let webUrl: string | undefined;
    if (o.web) {
      const { port: webPort } = await onFreePort('web', (webPort, onExit) => launch('web', [o.entries?.web ?? join(ROOT, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { ...base, COORDINATOR_URL: coordinatorUrl }, join(ROOT, 'apps/web'), log, new RegExp(`^➜\\s+Local:\\s+http://127\\.0\\.0\\.1:${webPort}/?$`), readyMs, onExit));
      webUrl = `http://127.0.0.1:${webPort}`;
    }
    started = true;
    return { coordinatorUrl, webUrl, rpc, fake, network, replayDir, pids: procs.map((p) => p.child.pid!), stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

if (import.meta.main) {
  // handlers first: a signal or a crash during the start must still stop what is already running
  const ac = new AbortController();
  let stand: Stand | undefined;
  let ending = false;
  let code = 0;
  const end = (c: number) => {
    if (ending) return;
    ending = true;
    code = c;
    ac.abort(); // during the start this makes startStand stop its children itself; the catch below then exits
    if (stand) stand.stop().then(() => process.exit(code), () => process.exit(1));
  };
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => end(0));
  for (const ev of ['uncaughtException', 'unhandledRejection'] as const) {
    process.on(ev, (err) => {
      console.error(`stand: ${ev}: ${err instanceof Error ? err.message : String(err)}`);
      end(1);
    });
  }
  try {
    // DEV_STAND_ENTRIES (JSON {coordinator,worker,web}) swaps in stand-in children; the tests use it
    const entries = process.env.DEV_STAND_ENTRIES ? (JSON.parse(process.env.DEV_STAND_ENTRIES) as StandOptions['entries']) : undefined;
    stand = await startStand({ realRpc: realRpcFromEnv(process.env), networkJson: process.env.NETWORK_JSON?.trim() || undefined, web: !process.argv.includes('--no-web'), signal: ac.signal, onChildExit: () => end(1), entries, readyTimeoutMs: Number(process.env.DEV_STAND_READY_MS) || undefined });
    if (ending) await stand.stop().then(() => process.exit(code)); // a signal came after the last start step
    console.log(`stand up: coordinator ${stand.coordinatorUrl}${stand.webUrl ? `, Studio ${stand.webUrl}` : ''}; Ctrl-C stops everything`);
  } catch (err) {
    if (!ending) console.error(`stand: ${err instanceof Error ? err.message : 'start failed'}`);
    process.exit(ending ? code : 1);
  }
}
