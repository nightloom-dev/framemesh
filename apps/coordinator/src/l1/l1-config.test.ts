import { describe, expect, it } from 'vitest';
import { loadL1Config } from '../config.ts';

describe('loadL1Config', () => {
  it('no key file = L1 off', () => {
    expect(loadL1Config({})).toBeUndefined();
    expect(loadL1Config({ COORDINATOR_CKB_KEY_FILE: '', L1_STATE_DIR: '/s' })).toBeUndefined();
  });
  it('defaults: the public Pudge endpoint, 200 CKB stake, 5 minute poll limit', () => {
    expect(loadL1Config({ COORDINATOR_CKB_KEY_FILE: '/run/secrets/ckb', L1_STATE_DIR: '/var/lib/l1' })).toEqual({
      rpcUrl: 'https://testnet.ckb.dev/',
      keyFile: '/run/secrets/ckb',
      stakeShannons: 20_000_000_000n,
      stateDir: '/var/lib/l1',
      pollLimitMs: 300_000,
      pollIntervalMs: 1000,
    });
  });
  it('values, and errors that name the variable but never the value', () => {
    expect(loadL1Config({ COORDINATOR_CKB_KEY_FILE: '/k', L1_STATE_DIR: '/s', CKB_RPC_URL: 'http://127.0.0.1:8114', STAKE_CKB: '300', L1_POLL_LIMIT_MS: '60000' })).toMatchObject({ rpcUrl: 'http://127.0.0.1:8114', stakeShannons: 30_000_000_000n, pollLimitMs: 60_000 });
    expect(loadL1Config({ COORDINATOR_CKB_KEY_FILE: '/k', L1_STATE_DIR: '/s', CKB_RPC_URL: 'https://rpc.example/' })?.rpcUrl).toBe('https://rpc.example/');
    expect(loadL1Config({ COORDINATOR_CKB_KEY_FILE: '/k', L1_STATE_DIR: '/s', CKB_RPC_URL: 'http://localhost:8114/' })?.rpcUrl).toBe('http://localhost:8114/');
    const base = { COORDINATOR_CKB_KEY_FILE: '/k', L1_STATE_DIR: '/s' };
    for (const bad of [{ COORDINATOR_CKB_KEY_FILE: 'relative/key' }, { L1_STATE_DIR: 'rel' }, { L1_STATE_DIR: '' }, { CKB_RPC_URL: 'ws://x' }, { CKB_RPC_URL: 'http://node.example:8114' }, { CKB_RPC_URL: 'http://localhost.evil.example/' }, { STAKE_CKB: '10' }, { L1_POLL_LIMIT_MS: '5' }]) {
      const env = { ...base, ...bad };
      const name = Object.keys(bad)[0]!;
      expect(() => loadL1Config(env)).toThrow(new RegExp(name));
      expect(() => loadL1Config(env)).not.toThrow(/relative\/key|ws:\/\/x|node\.example/);
    }
  });
});
