// infra/docker-compose.yml: network layout and ports (SPEC 3.3, 10.1). `docker compose config` only parses
// and prints; it starts and pulls nothing. Without docker (CI runner without it) that part is skipped with a
// message, the checks that read the files directly still run.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const COMPOSE = join(ROOT, 'infra', 'docker-compose.yml');
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');

const NODES = ['fnn-artist', 'fnn-hub', 'fnn-w1', 'fnn-w2', 'fnn-w3'];
const WORKERS = [1, 2, 3];

interface Compose {
  services: Record<
    string,
    { ports?: { target: number; published?: string }[]; networks?: Record<string, { ipv4_address?: string } | null>; environment?: Record<string, string>; healthcheck?: { test: string[] }; restart?: string; logging?: { options?: Record<string, string> } }
  >;
  networks: Record<string, { internal?: boolean; driver_opts?: Record<string, string>; ipam?: { config?: { subnet: string }[] } }>;
}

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
    expect([...used].filter((v) => !declared.has(v))).toEqual([]);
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

  const members = (net: string) =>
    Object.entries(cfg.services).filter(([, s]) => net in (s.networks ?? {})).map(([n]) => n).sort();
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
});
