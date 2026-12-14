import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';

const ok = {
  WORKER_ID: 'w2', WORKER_TOKEN: 'test-token', COORDINATOR_URL: 'http://127.0.0.1:1',
  FNN_W2_RPC: 'http://node:8227', PRICE_PER_FRAME_SHANNONS: '15000000',
  BLENDER_BIN: '/opt/blender/blender',
};

describe('loadConfig', () => {
  it('reads the worker config, picking the node RPC by worker id', () => {
    expect(loadConfig(ok)).toEqual({
      worker: 'w2', token: 'test-token', coordinatorUrl: 'http://127.0.0.1:1', fnnRpc: 'http://node:8227', price: 15_000_000,
      blenderBin: '/opt/blender/blender', scenesDir: '/opt/framemesh/scenes',
    });
    expect(loadConfig({ ...ok, SCENES_DIR: '/s' }).scenesDir).toBe('/s');
  });
  it.each(['WORKER_ID', 'WORKER_TOKEN', 'COORDINATOR_URL', 'FNN_W2_RPC', 'PRICE_PER_FRAME_SHANNONS', 'BLENDER_BIN'])(
    'names the missing variable %s',
    (name) => {
      expect(() => loadConfig({ ...ok, [name]: '' })).toThrow(name);
    },
  );
  it('rejects bad values without echoing them', () => {
    for (const bad of [{ WORKER_ID: 'w9' }, { PRICE_PER_FRAME_SHANNONS: '1.5' }, { COORDINATOR_URL: 'ftp://x' }]) {
      expect(() => loadConfig({ ...ok, ...bad })).toThrow(/WORKER_ID|PRICE_PER_FRAME_SHANNONS|COORDINATOR_URL/);
    }
    expect(() => loadConfig({ ...ok, WORKER_ID: 'w9' })).not.toThrow(/w9/);
  });
  it('an empty or blank WORKER_TOKEN is refused, naming the variable and not the value', () => {
    for (const v of ['', '   ']) expect(() => loadConfig({ ...ok, WORKER_TOKEN: v })).toThrow('WORKER_TOKEN');
  });
  it('an error about another variable never carries the token', () => {
    const msg = (extra: Record<string, string>): string => {
      try { loadConfig({ ...ok, WORKER_TOKEN: 'tok-123', ...extra }); } catch (e) { return (e as Error).message; }
      throw new Error('expected loadConfig to throw');
    };
    for (const bad of [{ WORKER_ID: 'w9' }, { COORDINATOR_URL: 'ftp://x' }, { PRICE_PER_FRAME_SHANNONS: '0' }] as Record<string, string>[]) {
      expect(msg(bad)).not.toContain('tok-123');
    }
  });
  it('.env.example ships WORKER_TOKEN empty, like the other secrets', () => {
    const env = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    expect(env).toMatch(/^WORKER_TOKEN=$/m);
  });
});
