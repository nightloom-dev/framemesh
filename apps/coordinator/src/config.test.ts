import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';
import * as main from './main.ts';

const nodes = (id: (w: string) => string) => JSON.stringify({ nodes: ['w1', 'w2', 'w3'].map((role) => ({ role, node_id: id(role) })) });
const good = `0x02${'ab'.repeat(32)}`;
const env = {
  FNN_ARTIST_RPC: 'http://127.0.0.1:1',
  WORKER_TOKENS: 'aaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbb ,cccccccccccccccc',
  NETWORK_JSON: '/net.json',
  PRICE_PER_FRAME_SHANNONS: '15000000',
  MAX_FEE_SHANNONS: '800000',
};
const read = () => nodes((w) => `0x02${w.charCodeAt(1).toString(16).padStart(2, '0').repeat(32)}`);

describe('loadConfig', () => {
  it('reads everything in one place, with defaults', () => {
    const c = loadConfig(env, read);
    expect(c).toMatchObject({ host: '0.0.0.0', port: 8080, price: 15_000_000, maxFeeShannons: 800_000, tokens: { w1: 'aaaaaaaaaaaaaaaa', w3: 'cccccccccccccccc' } });
    expect(c.thresholds).toEqual({ ssim_min: 0.75, tile_ssim_min: 0.95, laplace_ratio_min: 0.5 });
    expect(loadConfig({ ...env, COORDINATOR_PORT: '0', SSIM_MIN: '0.8' }, read)).toMatchObject({ port: 0, thresholds: { ssim_min: 0.8 } });
  });
  it.each([
    ['FNN_ARTIST_RPC', { FNN_ARTIST_RPC: '' }],
    ['FNN_ARTIST_RPC', { FNN_ARTIST_RPC: 'ftp://x' }],
    ['WORKER_TOKENS', { WORKER_TOKENS: 'aaaaaaaaaaaaaaaa,bbbbbbbbbbbbbbbb' }],
    ['WORKER_TOKENS', { WORKER_TOKENS: 'short,bbbbbbbbbbbbbbbb,cccccccccccccccc' }],
    ['WORKER_TOKENS', { WORKER_TOKENS: 'aaaaaaaaaaaaaaaa,aaaaaaaaaaaaaaaa,cccccccccccccccc' }],
    ['NETWORK_JSON', { NETWORK_JSON: '' }],
    ['MAX_FEE_SHANNONS', { MAX_FEE_SHANNONS: '' }],
    ['MAX_FEE_SHANNONS', { MAX_FEE_SHANNONS: '1e3' }],
    ['PRICE_PER_FRAME_SHANNONS', { PRICE_PER_FRAME_SHANNONS: '0' }],
    ['COORDINATOR_PORT', { COORDINATOR_PORT: '70000' }],
    ['SSIM_MIN', { SSIM_MIN: '2' }],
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
    expect(loadConfig(env, () => nodes(() => good.toUpperCase().replace('0X', '0x'))).workerNodes.w1).toBe(good);
  });
});

describe('entry point', () => {
  it('importing it starts nothing; start() listens on the given port and stop() closes it', async () => {
    expect(typeof main.start).toBe('function');
    const dir = mkdtempSync(join(tmpdir(), 'coord-'));
    const file = join(dir, 'net.json');
    writeFileSync(file, nodes((w) => `0x02${w.charCodeAt(1).toString(16).padStart(2, '0').repeat(32)}`));
    const lines: string[] = [];
    const run = await main.start({ ...env, NETWORK_JSON: file, COORDINATOR_HOST: '127.0.0.1', COORDINATOR_PORT: '0' }, (l) => lines.push(l));
    const r = await fetch(`http://127.0.0.1:${run.address.port}/api/jobs/x`);
    expect(r.status).toBe(404);
    await run.stop();
    await expect(fetch(`http://127.0.0.1:${run.address.port}/api/jobs/x`)).rejects.toThrow();
    expect(lines.join('\n')).not.toContain('aaaaaaaaaaaaaaaa');
    expect(lines.join('\n')).toContain('references are not configured');
    await expect(main.start({ ...env, WORKER_TOKENS: 'x' }, () => {})).rejects.toThrow(/WORKER_TOKENS/);
  });
});
