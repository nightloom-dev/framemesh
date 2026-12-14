import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Hex } from '@framemesh/protocol';
import { SHANNONS_PER_CKB } from './client.ts';
import { createFakeClock, createFakeL1 } from './fake-l1.ts';
import { registerWorkers, stakeData } from './stake.ts';
import type { StakeWorker } from './stake.ts';

const dirs: string[] = [];
afterEach(() => void dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const STAKE = 200n * SHANNONS_PER_CKB;
const workers: StakeWorker[] = (['w1', 'w2', 'w3'] as const).map((worker, i) => ({
  worker,
  address: `ckt1qfake${i}xxxxxxxxxxxxxxxxxxxxxxxx`,
  fnn_node_id: `0x02${String(i + 1).repeat(64)}` as Hex,
  hw_profile: `rig ${i + 1}`,
}));

function rig(fake = createFakeL1(), stateFile?: string) {
  const file = stateFile ?? join(dirs[dirs.push(mkdtempSync(join(tmpdir(), 'fm-stake-'))) - 1]!, 'stake-state.json');
  const clock = createFakeClock();
  const run = (sleep = clock.sleep, ws = workers) => registerWorkers({ l1: fake.l1, workers: ws, stakeShannons: STAKE, stateFile: file, pollIntervalMs: 1000, pollLimitMs: 10_000, sleep, now: clock.now });
  return { fake, file, run };
}

describe('registerWorkers', () => {
  it('creates one cell per worker with their data and the stake as capacity, waiting for each before the next', async () => {
    const { fake, run } = rig();
    const out = await run();
    expect(out.map((o) => o.outcome)).toEqual(['created', 'created', 'created']);
    expect(fake.events).toEqual(['plan:stake', 'sent:stake', 'committed:stake', 'plan:stake', 'sent:stake', 'committed:stake', 'plan:stake', 'sent:stake', 'committed:stake']);
    for (const w of workers) expect(fake.stakeCells(w.address)).toEqual([{ address: w.address, data: stakeData(w), capacity: STAKE }]);
    expect(JSON.parse(stakeData(workers[0]!))).toEqual({ fnn_node_id: workers[0]!.fnn_node_id, hw_profile: 'rig 1' });
  });

  it('running it again creates nothing', async () => {
    const { fake, run } = rig();
    await run();
    const before = fake.sent.length;
    expect((await run()).map((o) => o.outcome)).toEqual(['exists', 'exists', 'exists']);
    expect(fake.sent.length).toBe(before);
  });

  it('a look-alike under the worker lock does not count: too little capacity, or another node id', async () => {
    const { fake, run } = rig();
    fake.putStake(workers[0]!.address, stakeData(workers[0]!), STAKE - 1n); // anyone may create a cell under a worker's lock
    fake.putStake(workers[1]!.address, stakeData({ ...workers[1]!, fnn_node_id: workers[2]!.fnn_node_id }), STAKE);
    fake.putStake(workers[2]!.address, 'not json', STAKE);
    expect((await run()).map((o) => o.outcome)).toEqual(['created', 'created', 'created']);
  });

  it('a cell with more capacity than the stake counts, and the node id decides, not the profile text', async () => {
    const { fake, run } = rig();
    fake.putStake(workers[0]!.address, stakeData({ ...workers[0]!, hw_profile: 'older text' }), STAKE * 2n);
    expect((await run()).map((o) => o.outcome)).toEqual(['exists', 'created', 'created']);
  });

  it('a run that died with a creation pending: the next run waits for it and does not duplicate', async () => {
    const { fake, file, run } = rig();
    void run(() => new Promise(() => {})).catch(() => {}); // sends the first stake and waits for ever
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.sent).toHaveLength(1);
    rmSync(`${file}.lock`); // the process is gone, so is its lock
    const out = await run();
    expect(out.map((o) => o.outcome)).toEqual(['exists', 'created', 'created']);
    expect(fake.stakeCells(workers[0]!.address)).toHaveLength(1);
  });

  it('two runs at once are refused; the lock of a dead process is taken over and removed at the end', async () => {
    const { fake, file, run } = rig();
    void run(() => new Promise(() => {})).catch(() => {});
    await new Promise((r) => setTimeout(r, 20));
    await expect(run()).rejects.toThrow('another process holds');
    writeFileSync(`${file}.lock`, String(spawnSync('true').pid)); // a pid that existed and is gone
    await run();
    expect(existsSync(`${file}.lock`)).toBe(false);
    expect(fake.stakeCells(workers[2]!.address)).toHaveLength(1);
  });

  it('a stake below the cell minimum, or a transaction the node drops, stops the run with a clear error', async () => {
    const a = rig();
    await expect(registerWorkers({ l1: a.fake.l1, workers, stakeShannons: 100n * SHANNONS_PER_CKB, stateFile: a.file, pollIntervalMs: 1, pollLimitMs: 5, sleep: async () => {}, now: () => 0 })).rejects.toThrow('below the minimum');
    const b = rig();
    b.fake.failNextSends = 1;
    await expect(b.run()).rejects.toThrow('dropped');
    expect(b.fake.stakeCells(workers[0]!.address)).toHaveLength(0);
  });
});
