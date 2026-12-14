import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Hex } from '@framemesh/protocol';
import { createCccL1, parseKey } from './ccc-client.ts';
import { FEE_RATE, guardNetwork, PUDGE_GENESIS_HASH, watchTx } from './client.ts';
import type { L1Client, TxStatus } from './client.ts';
import { createFakeClock, createFakeL1 } from './fake-l1.ts';
import { lockState } from './state-file.ts';

const H = `0x${'ab'.repeat(32)}` as Hex;

describe('network guard', () => {
  it('a client on another chain fails every write path before anything is built or a key is read', async () => {
    const fake = createFakeL1({ genesis: `0x${'cd'.repeat(32)}` });
    const l1 = guardNetwork(fake.l1);
    const calls: Array<() => Promise<unknown>> = [
      () => l1.planCreateReputation('{}'),
      () => l1.planUpdateReputation(H, '{}'),
      () => l1.planStake('ckt1qyqxxxxxxxxxxxxxxxxxxxxxxxx', '{}', 1n),
      () => l1.findReputationUnderLock(),
      () => l1.findStakeCells('ckt1qyqxxxxxxxxxxxxxxxxxxxxxxxx'),
      () => l1.readReputation(H),
      () => l1.txStatus(H),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow('not on CKB Pudge');
    expect(fake.keyReads).toBe(0);
    expect(fake.events).toEqual([]);
  });

  it('on Pudge it passes through, and asks the genesis once', async () => {
    const fake = createFakeL1();
    let asked = 0;
    const inner: L1Client = { ...fake.l1, genesisHash: async () => (asked++, PUDGE_GENESIS_HASH) };
    const l1 = guardNetwork(inner);
    await l1.planStake('a', '{}', 1n);
    await l1.planStake('a', '{}', 1n);
    expect(asked).toBe(1);
    expect(fake.keyReads).toBe(2);
  });
});

describe('watchTx', () => {
  const opts = (clock = createFakeClock()) => ({ pollIntervalMs: 1000, pollLimitMs: 5000, sleep: clock.sleep, now: clock.now });
  const scripted = (answers: Array<TxStatus | undefined | Error>): L1Client => {
    let i = 0;
    return {
      ...createFakeL1().l1,
      txStatus: async () => {
        const a = answers[Math.min(i++, answers.length - 1)];
        if (a instanceof Error) throw a;
        return a;
      },
    };
  };

  it('committed after pending', async () => {
    expect(await watchTx(scripted(['pending', 'pending', 'committed']), H, opts())).toBe('committed');
  });
  it('unknown for longer than the limit is dropped; pending in between restarts the count', async () => {
    expect(await watchTx(scripted([undefined]), H, opts())).toBe('dropped');
    const clock = createFakeClock();
    expect(await watchTx(scripted([undefined, undefined, undefined, 'pending', undefined, undefined, 'committed']), H, opts(clock))).toBe('committed');
  });
  it('a node that does not answer is an error after the limit, not a dropped transaction', async () => {
    await expect(watchTx(scripted([new Error('down')]), H, opts())).rejects.toThrow('does not answer');
  });
});

describe('ccc adapter', () => {
  it('parseKey takes 64 hex characters with or without 0x, and an error never carries the text', () => {
    const k = 'ab'.repeat(32);
    expect(parseKey(`${k}\n`)).toBe(`0x${k}`);
    expect(parseKey(`0x${k.toUpperCase()}`)).toBe(`0x${k}`);
    expect(() => parseKey('secret-looking-text')).toThrow(/64 hex/);
    try {
      parseKey('secret-looking-text');
    } catch (err) {
      expect((err as Error).message).not.toContain('secret-looking-text');
    }
  });
  it('the client it returns is the guarded one: on another chain no write path reads the key', async () => {
    let keyReads = 0;
    const wrongChain = { getHeaderByNumber: async () => ({ hash: `0x${'cd'.repeat(32)}` }) } as unknown as import('@ckb-ccc/ccc').ccc.Client;
    const l1 = createCccL1({ rpcUrl: 'https://x.invalid/', keyFile: '/nope', client: wrongChain, readFile: () => (keyReads++, 'ab'.repeat(32)) });
    await expect(l1.planStake('ckt1qyqxxxxxxxxxxxxxxxxxxxxxxxx', '{}', 1n)).rejects.toThrow('not on CKB Pudge');
    await expect(l1.planCreateReputation('{}')).rejects.toThrow('not on CKB Pudge');
    await expect(l1.findReputationUnderLock()).rejects.toThrow('not on CKB Pudge');
    expect(keyReads).toBe(0);
  });
  it('creating the client neither reads the key file nor calls the network', () => {
    let read = 0;
    createCccL1({ rpcUrl: 'http://127.0.0.1:1/', keyFile: '/nope', readFile: () => (read++, '') });
    expect(read).toBe(0);
    expect(FEE_RATE).toBe(1000n);
  });
});

describe('lockState', () => {
  it('one holder at a time; a dead, empty or garbled lock is taken over; release removes it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fm-lock-'));
    try {
      const file = join(dir, 'state.json');
      const release = lockState(file);
      expect(() => lockState(file)).toThrow('another process holds');
      release();
      // our own pid in a lock file this process did not take: the pid of a previous container life, not a holder
      writeFileSync(`${file}.lock`, String(process.pid));
      lockState(file)();
      for (const stale of ['', 'garbage', '0', '-5']) {
        writeFileSync(`${file}.lock`, stale);
        lockState(file)();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
