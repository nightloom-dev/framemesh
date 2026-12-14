import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rebalance } from '@framemesh/fnn';
import type { Fnn, RebalanceReport } from '@framemesh/fnn';
import { FakeFnn } from '@framemesh/fnn/fixtures';
import type { NodeRole } from '@framemesh/protocol';
import { createRebalanceTimer } from './rebalance-timer.ts';

const CKB = 100_000_000;
const ROLES: NodeRole[] = ['artist', 'hub', 'w1', 'w2', 'w3'];
const EVERY = 1000;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Artist 100 / 900 CKB to the hub, each worker 300 CKB on its side; the hub takes 5 % */
function stand(minBalance = 500 * CKB) {
  const clock = { t: 0 }; // the pass's own clock: its sleep advances it, no real or fake timer is involved
  const fake = new FakeFnn({ autoSettle: true, now: () => clock.t });
  const nodes = Object.fromEntries(ROLES.map((r) => [r, fake.addNode(r, { fee_ppm: r === 'hub' ? 50_000 : 0 })])) as Record<NodeRole, Fnn>;
  fake.addChannel('artist', 'hub', { a: 100 * CKB, b: 900 * CKB });
  for (const w of ['w1', 'w2', 'w3'] as const) fake.addChannel('hub', w, { a: 0, b: 300 * CKB });
  const artist = async () => (await nodes.artist.list_channels())[0]!.local_balance;
  const run = () => rebalance({ nodes, minBalance, hubFeePpm: 50_000, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
  return { nodes, artist, run };
}

function timer(over: Partial<Parameters<typeof createRebalanceTimer>[0]> & { run: () => Promise<RebalanceReport> }) {
  const logs: string[] = [];
  const t = createRebalanceTimer({ intervalMs: EVERY, busy: () => false, log: (m) => logs.push(m), ...over });
  return { t, logs };
}

describe('rebalance timer', () => {
  it('is off by default: interval 0 never calls the pass', async () => {
    const run = vi.fn();
    const { t } = timer({ intervalMs: 0, run });
    await vi.advanceTimersByTimeAsync(10 * EVERY);
    expect(run).not.toHaveBeenCalled();
    await t.stop();
  });

  it('does not start a pass while a job is live, and starts one when it ends', async () => {
    const s = stand();
    let live = true;
    const { t, logs } = timer({ run: s.run, busy: () => live });
    await vi.advanceTimersByTimeAsync(3 * EVERY);
    expect(await s.artist()).toBe(100 * CKB);
    expect(logs).toEqual([]);
    live = false;
    await vi.advanceTimersByTimeAsync(EVERY);
    await t.stop(); // waits for the pass the tick started
    expect(await s.artist()).toBeGreaterThan(100 * CKB);
  });

  it('pays nothing above the threshold', async () => {
    const s = stand(50 * CKB);
    const sends = (['w1', 'w2', 'w3'] as const).map((w) => vi.spyOn(s.nodes[w], 'send_payment'));
    const { t, logs } = timer({ run: s.run });
    await vi.advanceTimersByTimeAsync(EVERY);
    await t.stop();
    expect(sends.every((x) => x.mock.calls.length === 0)).toBe(true);
    expect(await s.artist()).toBe(100 * CKB);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('not needed');
  });

  it('a pass raises the Artist balance and writes one log line with roles and amounts, no ids', async () => {
    const s = stand();
    const { t, logs } = timer({ run: s.run });
    await vi.advanceTimersByTimeAsync(EVERY);
    await t.stop();
    expect(await s.artist()).toBeGreaterThan(100 * CKB);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/w1 paid \d+, w2 paid \d+, w3 paid \d+/);
    expect(logs[0]).not.toMatch(/0x[0-9a-f]{8}/i);
  });

  it('a failing pass is logged without its error text and the next pass still runs', async () => {
    const run = vi.fn<() => Promise<RebalanceReport>>()
      .mockRejectedValueOnce(new Error('secret node text 10.0.0.1'))
      .mockResolvedValue({ needed: false, artist_before: 7, artist_after: 7, workers: [] });
    const { t, logs } = timer({ run });
    await vi.advanceTimersByTimeAsync(2 * EVERY);
    expect(run).toHaveBeenCalledTimes(2);
    expect(logs).toEqual(['rebalance pass failed', 'rebalance: not needed, artist 7']);
    await t.stop();
  });

  it('two passes never overlap, and stop() waits for a running one', async () => {
    let release!: () => void;
    const run = vi.fn(() => new Promise<RebalanceReport>((r) => (release = () => r({ needed: false, artist_before: 1, artist_after: 1, workers: [] }))));
    const { t, logs } = timer({ run });
    await vi.advanceTimersByTimeAsync(3 * EVERY); // two more ticks while the first pass runs
    expect(run).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = t.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(EVERY);
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(stopped).toBe(true);
    expect(logs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * EVERY); // the timer is gone
    expect(run).toHaveBeenCalledTimes(1);
  });
});
