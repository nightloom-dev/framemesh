// Tests of infra/docker-compose.yml (kept here so that the root vitest collects them): network layout and ports (SPEC 3.3, 10.1). `docker compose config` only parses
// and prints; it starts and pulls nothing. Without docker (CI runner without it) that part is skipped with a
// message, the checks that read the files directly still run.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const COMPOSE = join(ROOT, 'infra', 'docker-compose.yml');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');

const NODES = ['fnn-artist', 'fnn-hub', 'fnn-w1', 'fnn-w2', 'fnn-w3'];
const WORKERS = [1, 2, 3];

interface Compose {
  services: Record<
    string,
    {
      image?: string;
      build?: { context: string; dockerfile?: string };
      command?: string[];
      profiles?: string[];
      read_only?: boolean;
      tmpfs?: string[];
      cpus?: number | string;
      mem_limit?: number | string;
      pids_limit?: number;
      cap_drop?: string[];
      security_opt?: string[];
      volumes?: { type: string; source: string; target: string; read_only?: boolean }[];
      depends_on?: Record<string, { condition: string }>;
      ports?: { target: number; published?: string }[];
      networks?: Record<string, { ipv4_address?: string } | null>;
      environment?: Record<string, string>;
      healthcheck?: { test: string[] };
      restart?: string;
      logging?: { options?: Record<string, string> };
    }
  >;
  networks: Record<string, { internal?: boolean; driver_opts?: Record<string, string>; ipam?: { config?: { subnet: string }[] } }>;
}

// Variables of coordinator branches that are not merged yet (their .env.example lines come with them); compose
// carries them with a default. Remove an entry when its branch lands and .env.example declares it.
const PENDING_ENV = ['UPLOAD_DIR', 'JOB_RATE_PER_MIN', 'MAX_QUEUED_JOBS', 'TRUST_PROXY', 'OUTPUT_MAX_BYTES', 'FFMPEG_BIN', 'FFMPEG_TIMEOUT_MS', 'MP4_MAX_BYTES'];

const BANNED_PORTS = [80, 443, 3000, 3306, 5432, 5678, 5679, 8080, 8443, 9090, 9093];

describe('files', () => {
  test.each(['hub', 'leaf'])('config.%s.yml: RPC does not listen on 0.0.0.0 or ::', (kind) => {
    const rpc = read('infra', 'fnn', `config.${kind}.yml`).split(/^rpc:/m)[1]!.split(/^\S/m)[0]!;
    const addr = /^\s*listening_addr:\s*"([^"]+)"/m.exec(rpc)?.[1];
    expect(addr).toBe('127.0.0.1:8227');
  });

  test('no password is written into the compose file; every *_PASSWORD comes from a variable', () => {
    const lines = read('infra', 'docker-compose.yml').split('\n').filter((l) => /PASSWORD/.test(l) && !l.trim().startsWith('#'));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l, l).toMatch(/PASSWORD:\s*\$\{[A-Z0-9_]+\}\s*$/);
  });

  test('fnn archive is pinned by sha256 and the build fails on a mismatch', () => {
    const dockerfile = read('infra', 'fnn', 'Dockerfile');
    expect(dockerfile).toContain('fnn_v0.10.1-x86_64-linux-portable.tar.gz');
    expect(dockerfile).toMatch(/echo "a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7 {2}\/tmp\/fnn\.tar\.gz" \| sha256sum -c -/);
  });

  test('every variable that compose and Caddyfile read is in .env.example', () => {
    const declared = new Set([...read('.env.example').matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));
    const used = new Set([
      ...read('infra', 'docker-compose.yml').matchAll(/\$\{([A-Z][A-Z0-9_]*)/g),
      ...read('infra', 'Caddyfile').matchAll(/\{\$([A-Z][A-Z0-9_]*)/g),
    ].map((m) => m[1]));
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter((v) => !declared.has(v) && !PENDING_ENV.includes(v))).toEqual([]);
  });

  test('the coordinator and workers pass every variable they read (.env.example, coordinator and worker sections)', () => {
    const compose = read('infra', 'docker-compose.yml');
    const block = (svc: string) => compose.split(new RegExp(`^  ${svc}:`, 'm'))[1]!.split(/^ {2}\S/m)[0]!;
    const coord = block('coordinator');
    for (const v of [
      'COORDINATOR_HOST', 'COORDINATOR_PORT', 'NETWORK_JSON', 'WORKER_TOKENS', 'PRICE_PER_FRAME_SHANNONS', 'MAX_FEE_SHANNONS',
      'ARTIST_MIN_BALANCE_SHANNONS', 'HUB_WORKER_MIN_BALANCE_SHANNONS', 'SSIM_MIN', 'TILE_SSIM_MIN', 'LAPLACE_RATIO_MIN',
      'CUSTOM_MAX_RES', 'CUSTOM_MAX_SPP', 'RENDER_TIMEOUT_MS', 'BLENDER_BIN', 'SCENES_DIR', 'RENDER_CLI', 'REPLAY_DIR', ...PENDING_ENV,
    ]) expect(coord, v).toMatch(new RegExp(`^      ${v}:`, 'm'));
    for (const v of ['WORKER_ID', 'WORKER_TOKEN', 'COORDINATOR_URL', 'PRICE_PER_FRAME_SHANNONS', 'BLENDER_BIN', 'SCENES_DIR']) {
      expect(block('worker-1'), v).toMatch(new RegExp(`^      ${v}:`, 'm'));
    }
  });

  test('Dockerfiles: Blender archive pinned by sha256 (the build fails on a mismatch), non-root user, Node 22', () => {
    for (const app of ['coordinator', 'worker']) {
      const d = read('apps', app, 'Dockerfile');
      expect(d, app).toContain('blender-${BLENDER_VERSION}-linux-x64.tar.xz');
      expect(d, app).toMatch(/ARG BLENDER_SHA256=[0-9a-f]{64}\n/);
      expect(d, app).toContain('sha256sum -c -');
      expect(d, app).toMatch(/^FROM node:22-bookworm-slim$/m);
      expect(d, app).toMatch(/^USER (?!root)\S+$/m);
      expect(d, app).toMatch(/npm ci /);
    }
    const c = read('apps', 'coordinator', 'Dockerfile');
    expect(c).toMatch(/^ARG BLENDER_SHA256=(.{64})$/m);
    expect(c).toContain('test -n "${BLENDER_SHA256}"');
    expect(c).toContain('ffmpeg');
    expect(c).toMatch(/ENV[^\n]*(\\\n[^\n]*)*FFMPEG_BIN=\/usr\/bin\/ffmpeg/);
    expect(read('apps', 'coordinator', 'Dockerfile').match(/ARG BLENDER_SHA256=(\w+)/)![1]).toBe(read('apps', 'worker', 'Dockerfile').match(/ARG BLENDER_SHA256=(\w+)/)![1]);
  });
});

const hasDocker = spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status === 0;
if (!hasDocker) console.warn('docker compose not available: compose config checks are skipped');

describe.skipIf(!hasDocker)('docker compose config', () => {
  let dir: string;
  let cfg: Compose;
  let cfgOverridden: Compose;
  const compose = (envFile: string) => {
    const r = spawnSync(
      'docker',
      ['compose', '--profile', '*', '-f', COMPOSE, '--env-file', envFile, 'config', '--format', 'json'],
      { encoding: 'utf8' },
    );
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout) as Compose;
  };
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'framemesh-compose-'));
    const env = join(dir, 'dummy.env');
    // Dummy values only; nothing here is a real key or password.
    writeFileSync(env, 'FRAMEMESH_DOMAIN=example.invalid\nFNN_DATA_DIR=/nonexistent/fnn\n');
    cfg = compose(env);
    // Same, with the Caddy host ports moved away from the ones this laptop never binds.
    const env2 = join(dir, 'ports.env');
    writeFileSync(env2, 'CADDY_HTTP_PORT=18081\nCADDY_HTTPS_PORT=18444\n');
    cfgOverridden = compose(env2);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // `channels` is the one-off setup (profile `setup`, no listener); it dials every node, so it sits on all rpc_* networks.
  const members = (net: string) =>
    Object.entries(cfg.services).filter(([n, s]) => n !== 'channels' && net in (s.networks ?? {})).map(([n]) => n).sort();
  const netsOf = (svc: string) => Object.keys(cfg.services[svc]!.networks ?? {});

  test('only caddy publishes host ports; 8227 is published by nobody', () => {
    const publishing = Object.entries(cfg.services).filter(([, s]) => (s.ports ?? []).length > 0).map(([n]) => n);
    expect(publishing).toEqual(['caddy']);
    for (const s of Object.values(cfg.services)) {
      expect((s.ports ?? []).filter((p) => p.target === 8227 || p.published === '8227')).toEqual([]);
    }
  });

  test('every node has a health check, a restart policy and a log size limit', () => {
    for (const n of NODES) {
      const s = cfg.services[n]!;
      expect(s.healthcheck?.test.join(' '), n).toMatch(/fnn-cli -u http:\/\/\$+RPC_LISTENING_ADDR info/);
      expect(s.restart, n).toBe('unless-stopped');
      expect(s.logging?.options?.['max-size'], n).toBeDefined();
    }
  });

  test.each(WORKERS)('worker-%i sees only the coordinator and its own node', (i) => {
    const allowed = new Set(['coordinator', `worker-${i}`, `fnn-w${i}`]);
    const nets = netsOf(`worker-${i}`);
    expect(nets).toEqual([`rpc_w${i}`]);
    for (const net of nets) {
      expect(cfg.networks[net]?.internal, net).toBe(true);
      expect(members(net).filter((m) => !allowed.has(m))).toEqual([]);
    }
    expect(members(`rpc_w${i}`)).toEqual([...allowed].sort());
  });

  test('RPC of Artist and Hub is reachable only by the coordinator', () => {
    expect(members('rpc_artist')).toEqual(['coordinator', 'fnn-artist']);
    expect(members('rpc_hub')).toEqual(['coordinator', 'fnn-hub']);
  });

  test('web is on the edge network only, so no node is reachable from it', () => {
    expect(netsOf('web')).toEqual(['edge']);
    expect(members('edge').filter((m) => m.startsWith('fnn-'))).toEqual([]);
  });

  test('only ingress and egress are not internal; nodes are never on ingress or edge', () => {
    const open = Object.entries(cfg.networks).filter(([, n]) => !n.internal).map(([n]) => n).sort();
    expect(open).toEqual(['egress', 'ingress']);
    expect(members('ingress')).toEqual(['caddy']);
    for (const n of NODES) expect(netsOf(n).filter((x) => x === 'ingress' || x === 'edge'), n).toEqual([]);
  });

  const RPC_NET: Record<string, string> = { 'fnn-artist': 'rpc_artist', 'fnn-hub': 'rpc_hub', 'fnn-w1': 'rpc_w1', 'fnn-w2': 'rpc_w2', 'fnn-w3': 'rpc_w3' };

  test('every node listens for RPC on its own static address of its own RPC network, inside 10.77.0.0/16', () => {
    for (const [n, net] of Object.entries(RPC_NET)) {
      const ip = cfg.services[n]!.networks?.[net]?.ipv4_address;
      expect(ip, n).toMatch(/^10\.77\.\d+\.\d+$/);
      expect(cfg.services[n]!.environment?.RPC_LISTENING_ADDR, n).toBe(`${ip}:8227`);
      expect(cfg.networks[net]?.ipam?.config?.[0]?.subnet, net).toMatch(/^10\.77\.\d+\.\d+\/\d+$/);
    }
  });

  test('each rpc network holds exactly the node and its intended clients', () => {
    expect(members('rpc_artist')).toEqual(['coordinator', 'fnn-artist']);
    expect(members('rpc_hub')).toEqual(['coordinator', 'fnn-hub']);
    for (const i of WORKERS) expect(members(`rpc_w${i}`)).toEqual(['coordinator', `fnn-w${i}`, `worker-${i}`]);
  });

  test('clients dial nodes by their static address, not by a service name', () => {
    for (const [n, net] of Object.entries(RPC_NET)) {
      const key = `FNN_${n.slice(4).toUpperCase()}_RPC`;
      const url = cfg.services.coordinator!.environment?.[key];
      expect(url, key).toBe(`http://${cfg.services[n]!.networks?.[net]?.ipv4_address}:8227`);
    }
  });

  test('egress keeps traffic between containers off', () => {
    expect(cfg.networks.egress?.driver_opts?.['com.docker.network.bridge.enable_icc']).toBe('false');
  });

  test('no resolved *_PASSWORD value is a literal (empty with the dummy env)', () => {
    for (const [n, s] of Object.entries(cfg.services)) {
      for (const [k, v] of Object.entries(s.environment ?? {})) if (/PASSWORD/.test(k)) expect(v, `${n} ${k}`).toBe('');
    }
  });

  test('host ports: only caddy, the variables take effect, no banned port with the overridden ones', () => {
    const pub = (c: Compose) =>
      Object.entries(c.services).flatMap(([n, s]) => (s.ports ?? []).map((p) => `${n}:${p.published}`)).sort();
    expect(pub(cfg)).toEqual(['caddy:443', 'caddy:443', 'caddy:80']);
    expect(pub(cfgOverridden)).toEqual(['caddy:18081', 'caddy:18444', 'caddy:18444']);
    for (const s of Object.values(cfgOverridden.services)) {
      for (const p of s.ports ?? []) expect(BANNED_PORTS).not.toContain(Number(p.published));
    }
  });

  const APP = ['coordinator', 'worker-1', 'worker-2', 'worker-3'];

  test('coordinator and workers are real services: built from the repository root, no placeholder image', () => {
    for (const n of APP) {
      const s = cfg.services[n]!;
      expect(s.image, n).not.toMatch(/^alpine/);
      expect(s.command, n).toBeFalsy();
      expect(s.build?.context, n).toBe(ROOT);
      expect(s.build?.dockerfile, n).toBe(n === 'coordinator' ? 'apps/coordinator/Dockerfile' : 'apps/worker/Dockerfile');
    }
    // no placeholder left
    expect(Object.entries(cfg.services).filter(([, s]) => s.image?.startsWith('alpine')).map(([n]) => n)).toEqual([]);
    expect(read('infra', 'docker-compose.yml')).not.toMatch(/PLACEHOLDER/);
  });

  test('web: Studio image from apps/web/Dockerfile, sandboxed, memory limit, healthcheck on port 80, edge network only', () => {
    const w = cfg.services.web!;
    expect(w.build).toMatchObject({ context: ROOT, dockerfile: 'apps/web/Dockerfile' });
    expect(w.profiles).toEqual(['app']);
    expect(w.read_only).toBe(true);
    expect(w.cap_drop).toEqual(['ALL']);
    expect(w.security_opt).toContain('no-new-privileges:true');
    expect(Number(w.mem_limit)).toBeGreaterThan(0);
    expect(w.healthcheck?.test.join(' ')).toContain('127.0.0.1:80/');
    expect(w.ports ?? []).toEqual([]);
    expect(Object.keys(w.networks ?? {})).toEqual(['edge']);
  });

  test('sandbox (SPEC 8.2): read-only root, tmpfs /tmp, memory and CPU limits, no capabilities, restart policy', () => {
    for (const n of APP) {
      const s = cfg.services[n]!;
      expect(s.read_only, n).toBe(true);
      expect(s.tmpfs?.some((t) => t.startsWith('/tmp:') || t === '/tmp'), n).toBe(true);
      expect(Number(s.mem_limit), n).toBeGreaterThanOrEqual(1 << 30);
      expect(Number(s.cpus), n).toBeGreaterThan(0);
      expect(s.pids_limit, n).toBeGreaterThan(0);
      expect(s.cap_drop, n).toEqual(['ALL']);
      expect(s.security_opt, n).toContain('no-new-privileges:true');
      expect(s.restart, n).toBe('unless-stopped');
      expect(s.healthcheck?.test.join(' '), n).toContain('/api/health');
    }
    expect(Number(cfg.services['worker-1']!.cpus)).toBe(2); // Blender runs with -t 2
  });

  test('coordinator: healthcheck on /api/health, TRUST_PROXY=1, data volumes, waits for Artist and Hub', () => {
    const c = cfg.services.coordinator!;
    expect(c.healthcheck?.test.join(' ')).toContain('127.0.0.1:8080/api/health');
    expect(c.environment?.TRUST_PROXY).toBe('1');
    const vol = (target: string) => c.volumes?.find((v) => v.target === target);
    expect(vol(c.environment!.REPLAY_DIR!)).toMatchObject({ type: 'volume', source: 'replays' });
    expect(vol(c.environment!.UPLOAD_DIR!)).toMatchObject({ type: 'volume', source: 'uploads' });
    expect(vol(dirname(c.environment!.NETWORK_JSON!))).toMatchObject({ type: 'bind', source: join(ROOT, 'infra', 'net'), read_only: true });
    expect(c.depends_on).toMatchObject({ 'fnn-artist': { condition: 'service_healthy' }, 'fnn-hub': { condition: 'service_healthy' } });
    // WORKER_TOKENS is built from the three per-worker tokens, in order
    expect(c.environment?.WORKER_TOKENS?.split(',').length).toBe(3);
  });

  test('coordinator L1: state in a named volume, the key only as a read-only mounted file, off while no host file is named', () => {
    const c = cfg.services.coordinator!;
    expect(c.volumes?.find((v) => v.target === c.environment!.L1_STATE_DIR)).toMatchObject({ type: 'volume', source: 'l1' });
    expect(c.volumes?.find((v) => v.target === '/run/secrets/ckb-coordinator.key')).toMatchObject({ type: 'bind', read_only: true });
    expect(c.environment?.COORDINATOR_CKB_KEY_FILE ?? '').toBe(''); // the test environment names no host key file
    expect(c.environment?.CKB_RPC_URL).toBe('https://testnet.ckb.dev/');
    expect(read('apps', 'coordinator', 'Dockerfile')).toContain('/var/lib/framemesh/l1'); // the volume starts owned by the coordinator user
  });

  test.each(WORKERS)('worker-%i waits for its node (healthy) and the coordinator (started), dials the coordinator by address, no route out', (i) => {
    const w = cfg.services[`worker-${i}`]!;
    // started, not healthy: /api/health answers 503 until all three workers are connected, so waiting for health deadlocks the start
    expect(w.depends_on).toMatchObject({ [`fnn-w${i}`]: { condition: 'service_healthy' }, coordinator: { condition: 'service_started' } });
    expect(w.depends_on?.coordinator?.condition).not.toBe('service_healthy');
    expect(w.environment?.COORDINATOR_URL).toBe(`http://${cfg.services.coordinator!.networks?.[`rpc_w${i}`]?.ipv4_address}:8080`);
    expect(w.environment?.WORKER_ID).toBe(`w${i}`);
    expect(w.environment?.[`FNN_W${i}_RPC`]).toBeDefined();
    expect(w.ports ?? []).toEqual([]);
    for (const net of netsOf(`worker-${i}`)) expect(cfg.networks[net]?.internal, net).toBe(true);
    // the other workers' nodes and the Artist/Hub RPC are not in its environment
    expect(Object.keys(w.environment ?? {}).filter((k) => /^FNN_.*_RPC$/.test(k))).toEqual([`FNN_W${i}_RPC`]);
  });

  test('healthchecks are liveness checks: any answer of /api/health (200 or 503) is healthy, no answer is not', () => {
    for (const n of ['coordinator', 'worker-1', 'worker-2', 'worker-3']) {
      const t = cfg.services[n]!.healthcheck!.test.join(' ');
      expect(t, n).toContain('/api/health');
      expect(t, n).toContain('r.status===200||r.status===503');
      expect(t, n).not.toContain('r.ok');
    }
  });

  test('the Replay and upload volumes are named volumes of the project', () => {
    expect(Object.keys(cfg.volumes ?? {}).sort()).toEqual(['caddy_config', 'caddy_data', 'l1', 'replays', 'uploads']);
  });

  test('channel setup: one-off service in its own profile, runs setup-channels, writes network.json to the host directory', () => {
    const c = cfg.services.channels!;
    expect(c.profiles).toEqual(['setup']);
    expect(c.restart).toBe('no');
    expect(c.command?.join(' ')).toContain('setup-channels.ts');
    expect(c.environment?.NETWORK_JSON).toBe('/out/network.json');
    // only the dedicated directory, not the whole infra/ directory
    expect(c.volumes?.filter((v) => v.type === 'bind').map((v) => [v.source, v.target, v.read_only ?? false])).toEqual([[join(ROOT, 'infra', 'net'), '/out', false]]);
    expect(c.environment?.NETWORK_JSON?.startsWith('/out/')).toBe(true);
    expect(c.ports ?? []).toEqual([]);
    for (const n of NODES) expect(c.depends_on?.[n]?.condition, n).toBe('service_healthy');
    // it dials the nodes at their static addresses
    for (const [n, net] of Object.entries(RPC_NET)) {
      const key = `FNN_${n.slice(4).toUpperCase()}_RPC`;
      expect(c.environment?.[key], key).toBe(cfg.services.coordinator!.environment?.[key]);
      expect(net in (c.networks ?? {}), net).toBe(true);
    }
    expect(Object.keys(c.networks ?? {}).filter((x) => !x.startsWith('rpc_'))).toEqual([]);
  });

  test('no node publishes RPC and the nodes with one p2p network listen on that address only', () => {
    for (const [n, addr] of [['fnn-artist', '10.77.10.2'], ['fnn-w1', '10.77.11.3'], ['fnn-w2', '10.77.12.3'], ['fnn-w3', '10.77.13.3']] as const) {
      expect(cfg.services[n]!.environment?.FIBER_LISTENING_ADDR, n).toBe(`/ip4/${addr}/tcp/8228`);
    }
  });
});
