import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.ts';
import * as main from './main.ts';

/** directories this file made with mkdtempSync; removed after each test */
const made: string[] = [];
const mkTmp = (prefix: string) => {
  const d = mkdtempSync(prefix);
  made.push(d);
  return d;
};
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ROLES = ['artist', 'hub', 'w1', 'w2', 'w3'];
const PAIRS = [['artist', 'hub'], ['hub', 'w1'], ['hub', 'w2'], ['hub', 'w3']];
const hex = (n: number, bytes: number) => `0x${n.toString(16).padStart(2, '0').repeat(bytes)}`;
/** a valid network file; `id` names each node's id */
const nodes = (id: (w: string) => string) =>
  JSON.stringify({
    nodes: ROLES.map((role) => ({ role, node_id: id(role) })),
    channels: PAIRS.map(([from, to], i) => ({ channel_id: hex(0x50 + i, 32), from, to, funding_tx: hex(0x60 + i, 32), capacity: 10, local_balance: 5, remote_balance: 5, fee_ppm: 0, ready: true })),
    hub_peers: [],
    explorer_tx_url: 'https://x/{tx}',
  });
const good = `0x02${'ab'.repeat(32)}`;
const env = {
  FNN_ARTIST_RPC: 'http://127.0.0.1:1',
  FNN_HUB_RPC: 'http://127.0.0.1:2',
  FNN_W1_RPC: 'http://127.0.0.1:3',
  FNN_W2_RPC: 'http://127.0.0.1:4',
  FNN_W3_RPC: 'http://127.0.0.1:5',
  WORKER_TOKENS: 'aaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbb ,cccccccccccccccc',
  NETWORK_JSON: '/net.json',
  PRICE_PER_FRAME_SHANNONS: '15000000',
  MAX_FEE_SHANNONS: '800000',
  SCENES_DIR: '/scenes',
};
const read = () => nodes((w) => `0x02${w.charCodeAt(w.length - 1).toString(16).padStart(2, '0').repeat(32)}`);

describe('loadConfig', () => {
  it('reads everything in one place, with defaults', () => {
    const c = loadConfig(env, read);
    expect(c).toMatchObject({ host: '0.0.0.0', port: 8080, price: 15_000_000, maxFeeShannons: 800_000, tokens: { w1: 'aaaaaaaaaaaaaaaa', w3: 'cccccccccccccccc' } });
    expect(c.thresholds).toEqual({ ssim_min: 0.75, tile_ssim_min: 0.95, laplace_ratio_min: 0.5 });
    expect(c).toMatchObject({ artistMinBalance: 15_000_000 * 24, hubWorkerMinBalance: 15_000_000, blenderBin: '/opt/blender/blender', rpc: { hub: 'http://127.0.0.1:2', w3: 'http://127.0.0.1:5' } });
    expect(c).toMatchObject({ scenesDir: '/scenes', renderTimeoutMs: 60000 });
    expect(c.renderCli).toBeUndefined();
    expect(loadConfig({ ...env, RENDER_CLI: '/w/render-cli.ts', RENDER_TIMEOUT_MS: '5000' }, read)).toMatchObject({ renderCli: '/w/render-cli.ts', renderTimeoutMs: 5000 });
    expect(loadConfig({ ...env, ARTIST_MIN_BALANCE_SHANNONS: '7', HUB_WORKER_MIN_BALANCE_SHANNONS: '9' }, read)).toMatchObject({ artistMinBalance: 7, hubWorkerMinBalance: 9 });
    expect(loadConfig({ ...env, COORDINATOR_PORT: '0', SSIM_MIN: '0.8' }, read)).toMatchObject({ port: 0, thresholds: { ssim_min: 0.8 } });
  });
  it('rebalance timer variables: off and 50000 ppm by default, values, errors that name the variable', () => {
    expect(loadConfig(env, read)).toMatchObject({ rebalanceIntervalMs: 0, hubFeePpm: 50_000 });
    expect(loadConfig({ ...env, REBALANCE_INTERVAL_MS: '60000', HUB_FEE_PPM: '1000' }, read)).toMatchObject({ rebalanceIntervalMs: 60_000, hubFeePpm: 1000 });
    expect(() => loadConfig({ ...env, REBALANCE_INTERVAL_MS: 'soon' }, read)).toThrow(/REBALANCE_INTERVAL_MS/);
  });
  it('upload and limit variables: defaults, values, and errors that name the variable', () => {
    expect(loadConfig(env, read)).toMatchObject({ jobRatePerMin: 10, maxQueuedJobs: 16, trustProxy: false, rogueRoute: true });
    expect(loadConfig(env, read).uploadDir).toBeUndefined();
    expect(loadConfig({ ...env, UPLOAD_DIR: '/up', JOB_RATE_PER_MIN: '3', MAX_QUEUED_JOBS: '5', TRUST_PROXY: '1', ROGUE_ROUTE: '0' }, read)).toMatchObject({ rogueRoute: false, uploadDir: '/up', jobRatePerMin: 3, maxQueuedJobs: 5, trustProxy: true });
    for (const bad of [{ UPLOAD_DIR: 'up' }, { JOB_RATE_PER_MIN: '0' }, { MAX_QUEUED_JOBS: 'x' }, { TRUST_PROXY: 'yes' }, { ROGUE_ROUTE: 'yes' }, { ROGUE_ROUTE: '2' }]) {
      expect(() => loadConfig({ ...env, ...bad }, read)).toThrow(new RegExp(Object.keys(bad)[0]!));
    }
  });

  it('replay limits default to 64 MB a record, 1024 MB in all and a 5 minute tail, and are configurable', () => {
    expect(loadConfig(env, read)).toMatchObject({ replayJobMaxBytes: 64 * 1048576, replayMaxBytes: 1024 * 1048576, replayTailMaxMs: 300000 });
    expect(loadConfig({ ...env, REPLAY_JOB_MAX_MB: '8', REPLAY_MAX_MB: '16', REPLAY_TAIL_MAX_MS: '2000' }, read)).toMatchObject({ replayJobMaxBytes: 8 * 1048576, replayMaxBytes: 16 * 1048576, replayTailMaxMs: 2000 });
  });
  it('REPLAY_DIR: unset or empty = recording off, an absolute path is kept', () => {
    expect(loadConfig(env, read).replayDir).toBeUndefined();
    expect(loadConfig({ ...env, REPLAY_DIR: '  ' }, read).replayDir).toBeUndefined();
    expect(loadConfig({ ...env, REPLAY_DIR: '/var/replays' }, read).replayDir).toBe('/var/replays');
  });
  it.each([
    ['FNN_ARTIST_RPC', { FNN_ARTIST_RPC: '' }],
    ['FNN_ARTIST_RPC', { FNN_ARTIST_RPC: 'ftp://x' }],
    ['FNN_HUB_RPC', { FNN_HUB_RPC: '' }],
    ['FNN_W1_RPC', { FNN_W1_RPC: 'nope' }],
    ['FNN_W2_RPC', { FNN_W2_RPC: '' }],
    ['FNN_W3_RPC', { FNN_W3_RPC: '' }],
    ['HUB_WORKER_MIN_BALANCE_SHANNONS', { HUB_WORKER_MIN_BALANCE_SHANNONS: 'x1' }],
    ['ARTIST_MIN_BALANCE_SHANNONS', { ARTIST_MIN_BALANCE_SHANNONS: '0' }],
    ['WORKER_TOKENS', { WORKER_TOKENS: 'aaaaaaaaaaaaaaaa,bbbbbbbbbbbbbbbb' }],
    ['WORKER_TOKENS', { WORKER_TOKENS: 'short,bbbbbbbbbbbbbbbb,cccccccccccccccc' }],
    ['WORKER_TOKENS', { WORKER_TOKENS: 'aaaaaaaaaaaaaaaa,aaaaaaaaaaaaaaaa,cccccccccccccccc' }],
    ['NETWORK_JSON', { NETWORK_JSON: '' }],
    ['SCENES_DIR', { SCENES_DIR: '' }],
    ['SCENES_DIR', { SCENES_DIR: 'relative/dir' }],
    ['RENDER_CLI', { RENDER_CLI: 'worker/render-cli.ts' }],
    ['RENDER_TIMEOUT_MS', { RENDER_TIMEOUT_MS: '999' }],
    ['MAX_FEE_SHANNONS', { MAX_FEE_SHANNONS: '' }],
    ['MAX_FEE_SHANNONS', { MAX_FEE_SHANNONS: '1e3' }],
    ['PRICE_PER_FRAME_SHANNONS', { PRICE_PER_FRAME_SHANNONS: '0' }],
    ['COORDINATOR_PORT', { COORDINATOR_PORT: '70000' }],
    ['SSIM_MIN', { SSIM_MIN: '2' }],
    ['REPLAY_DIR', { REPLAY_DIR: 'replays' }],
    ['REPLAY_DIR', { REPLAY_DIR: './replays' }],
    ['REPLAY_JOB_MAX_MB', { REPLAY_JOB_MAX_MB: '0' }],
    ['REPLAY_MAX_MB', { REPLAY_MAX_MB: '100', REPLAY_JOB_MAX_MB: '64' }],
    ['REPLAY_TAIL_MAX_MS', { REPLAY_TAIL_MAX_MS: '10' }],
  ])('a bad %s is a start error that names it and never prints a value', (name, patch) => {
    const bad = { ...env, ...patch };
    let msg = '';
    try {
      loadConfig(bad, read);
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain(name);
    for (const v of Object.values(patch)) if (v.length > 3) expect(msg).not.toContain(v);
    expect(msg).not.toContain('aaaaaaaaaaaaaaaa');
  });
  it('a network file that is unreadable, malformed or lacks a worker node is an error naming NETWORK_JSON', () => {
    for (const reader of [() => { throw new Error('ENOENT /secret/path'); }, () => '{', () => nodes(() => 'nope'), () => '{"nodes":[]}', () => 'null']) {
      expect(() => loadConfig(env, reader)).toThrow(/NETWORK_JSON/);
      try { loadConfig(env, reader); } catch (e) { expect((e as Error).message).not.toContain('/secret'); }
    }
    // the file must be what the channel setup writes: lower case ids, four channels, the template
    expect(() => loadConfig(env, () => nodes(() => good.toUpperCase().replace('0X', '0x')))).toThrow(/NETWORK_JSON/);
    expect(() => loadConfig(env, () => nodes((w) => (w === 'hub' ? 'nope' : good)))).toThrow(/NETWORK_JSON/);
  });
});

/** real paths for the start-up checks: an executable stub standing for Blender, a scenes directory */
function realPaths() {
  const dir = mkTmp(join(tmpdir(), 'coord-paths-'));
  const bin = join(dir, 'blender');
  writeFileSync(bin, '#!/bin/sh\n');
  chmodSync(bin, 0o755);
  const scenes = join(dir, 'scenes');
  mkdirSync(scenes);
  return { dir, bin, scenes, plain: join(dir, 'plain-file') };
}

describe('entry point', () => {
  it('start() refuses to start on a Blender, scenes directory or render entry that is not there, naming the variable', async () => {
    const p = realPaths();
    writeFileSync(p.plain, 'x');
    const file = join(p.dir, 'net.json');
    writeFileSync(file, nodes((w) => `0x02${w.charCodeAt(w.length - 1).toString(16).padStart(2, '0').repeat(32)}`));
    const base = { ...env, NETWORK_JSON: file, COORDINATOR_HOST: '127.0.0.1', COORDINATOR_PORT: '0', BLENDER_BIN: p.bin, SCENES_DIR: p.scenes };
    const fails = async (patch: Record<string, string>, name: string) => {
      const e = await main.start({ ...base, ...patch }, () => {}).then(() => '', (x: Error) => x.message);
      expect(e).toContain(name);
      for (const v of Object.values(patch)) expect(e).not.toContain(v); // the variable, not the path
    };
    await fails({ BLENDER_BIN: join(p.dir, 'missing') }, 'BLENDER_BIN');
    await fails({ BLENDER_BIN: p.plain }, 'BLENDER_BIN'); // exists, not executable
    await fails({ BLENDER_BIN: p.scenes }, 'BLENDER_BIN'); // a directory
    await fails({ SCENES_DIR: join(p.dir, 'missing') }, 'SCENES_DIR');
    await fails({ SCENES_DIR: p.plain }, 'SCENES_DIR'); // a file
    await fails({ RENDER_CLI: join(p.dir, 'missing.ts') }, 'RENDER_CLI');
    await fails({ RENDER_CLI: p.scenes }, 'RENDER_CLI'); // a directory
  });

  it('importing it starts nothing; start() listens on the given port and stop() closes it', async () => {
    expect(typeof main.start).toBe('function');
    const dir = mkTmp(join(tmpdir(), 'coord-'));
    const file = join(dir, 'net.json');
    writeFileSync(file, nodes((w) => `0x02${w.charCodeAt(w.length - 1).toString(16).padStart(2, '0').repeat(32)}`));
    const lines: string[] = [];
    const p = realPaths();
    const run = await main.start({ ...env, NETWORK_JSON: file, COORDINATOR_HOST: '127.0.0.1', COORDINATOR_PORT: '0', BLENDER_BIN: p.bin, SCENES_DIR: p.scenes }, (l) => lines.push(l));
    const r = await fetch(`http://127.0.0.1:${run.address.port}/api/jobs/x`);
    expect(r.status).toBe(404);
    await run.stop();
    await expect(fetch(`http://127.0.0.1:${run.address.port}/api/jobs/x`)).rejects.toThrow();
    expect(lines.join('\n')).not.toContain('aaaaaaaaaaaaaaaa');
    expect(lines.join('\n')).not.toContain('references are not configured');
    await expect(main.start({ ...env, WORKER_TOKENS: 'x' }, () => {})).rejects.toThrow(/WORKER_TOKENS/);
  });

  it('with L1 on, start() takes the state lock, stop() releases it, a second start is refused, and a failed start releases it', async () => {
    const dir = mkTmp(join(tmpdir(), 'coord-l1-'));
    const file = join(dir, 'net.json');
    writeFileSync(file, nodes((w) => `0x02${w.charCodeAt(w.length - 1).toString(16).padStart(2, '0').repeat(32)}`));
    const keyFile = join(dir, 'ckb.key');
    writeFileSync(keyFile, 'not read at start');
    const p = realPaths();
    const lock = join(dir, 'state', 'anchor-state.json.lock');
    const base = { ...env, NETWORK_JSON: file, COORDINATOR_HOST: '127.0.0.1', COORDINATOR_PORT: '0', BLENDER_BIN: p.bin, SCENES_DIR: p.scenes, COORDINATOR_CKB_KEY_FILE: keyFile, L1_STATE_DIR: join(dir, 'state') };
    const first = await main.start(base, () => {});
    expect(existsSync(lock)).toBe(true);
    await expect(main.start(base, () => {})).rejects.toThrow('another process holds');
    expect(existsSync(lock)).toBe(true); // the refused start did not take the first one's lock away
    await first.stop();
    expect(existsSync(lock)).toBe(false);
    // a start that fails after the lock was taken (the port is busy) releases it
    const busy = createServer().listen(0, '127.0.0.1');
    await new Promise((r) => busy.once('listening', r));
    try {
      await expect(main.start({ ...base, COORDINATOR_PORT: String((busy.address() as { port: number }).port) }, () => {})).rejects.toThrow();
      expect(existsSync(lock)).toBe(false);
    } finally {
      busy.close();
    }
    await (await main.start(base, () => {})).stop(); // and a new start works
  });

  it('start() passes ROGUE_ROUTE through: 0 = no route (404), otherwise the route answers (400 for an empty mode)', async () => {
    const dir = mkTmp(join(tmpdir(), 'coord-'));
    const file = join(dir, 'net.json');
    writeFileSync(file, nodes((w) => `0x02${w.charCodeAt(w.length - 1).toString(16).padStart(2, '0').repeat(32)}`));
    const p = realPaths();
    const base = { ...env, NETWORK_JSON: file, COORDINATOR_HOST: '127.0.0.1', COORDINATOR_PORT: '0', BLENDER_BIN: p.bin, SCENES_DIR: p.scenes };
    const status = async (patch: Record<string, string>) => {
      const run = await main.start({ ...base, ...patch }, () => {});
      try {
        return (await fetch(`http://127.0.0.1:${run.address.port}/api/demo/rogue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status;
      } finally {
        await run.stop();
      }
    };
    expect(await status({ ROGUE_ROUTE: '0' })).toBe(404);
    expect(await status({})).toBe(400);
    expect(await status({ ROGUE_ROUTE: '1' })).toBe(400);
  });

  it('start() gives the node clients a 3 s timeout and reports the Blender file as ok', async () => {
    const dir = mkTmp(join(tmpdir(), 'coord-'));
    const file = join(dir, 'net.json');
    writeFileSync(file, nodes((w) => `0x02${w.charCodeAt(w.length - 1).toString(16).padStart(2, '0').repeat(32)}`));
    // a node that accepts the request and never answers
    let onAsked!: () => void;
    const asked = new Promise<void>((r) => (onAsked = r));
    const hang = createServer(() => onAsked());
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', () => r()));
    const hangPort = (hang.address() as { port: number }).port;
    const p = realPaths();
    const base = { ...env, SCENES_DIR: p.scenes, NETWORK_JSON: file, COORDINATOR_HOST: '127.0.0.1', COORDINATOR_PORT: '0', FNN_HUB_RPC: `http://127.0.0.1:${hangPort}` };
    const health = async (patch: Record<string, string>) => {
      const run = await main.start({ ...base, ...patch }, () => {});
      try {
        // only the client timers are fake: sockets stay real, no real waiting
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        let done = false;
        const req = fetch(`http://127.0.0.1:${run.address.port}/api/health`).then(async (r) => {
          done = true;
          return (await r.json()) as { checks: Record<string, { ok: boolean }> };
        });
        await asked; // the client's request is out, so its timer is set (no cap on turns: a loaded machine is slow, not wrong)
        await vi.advanceTimersByTimeAsync(2999);
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
        expect(done).toBe(false); // not answered before the 3 s client timeout
        await vi.advanceTimersByTimeAsync(1);
        return (await req).checks;
      } finally {
        vi.useRealTimers();
        await run.stop();
      }
    };
    try {
      const checks = await health({ BLENDER_BIN: process.execPath });
      expect(checks.blender!.ok).toBe(true);
      expect(checks.node_hub!.ok).toBe(false);
    } finally {
      hang.closeAllConnections();
      hang.close();
    }
  });
});
