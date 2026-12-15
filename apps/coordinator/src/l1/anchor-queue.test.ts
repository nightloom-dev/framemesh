import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Hex, JobEvent, WorkerId } from '@framemesh/protocol';
import { createAnchorQueue } from './anchor-queue.ts';
import { createFakeClock, createFakeL1 } from './fake-l1.ts';
import type { FakeL1 } from './fake-l1.ts';
import { parseReputation } from './reputation.ts';

const dirs: string[] = [];
afterEach(() => void dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const ph = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
/** a finished job of one paid and verified frame */
const history = (n: number, worker: WorkerId = 'w1'): JobEvent[] => [
  { ts: 1, type: 'frame_assigned', k: 0, worker },
  { ts: 1, type: 'frame_encrypted', k: 0, worker, invoice: 'i', payment_hash: ph(n), nonce: ph(1), aad: 'a' },
  { ts: 1, type: 'frame_paid', k: 0, preimage: ph(2), fee: 1, payment_ms: 1 },
  { ts: 1, type: 'frame_verified', k: 0, ssim: 1, tile_score: 1, laplace_ratio: 1, verify_ms: 1, verdict: 'PASS' },
  { ts: 1, type: 'job_done' },
];

function rig(fake: FakeL1 = createFakeL1(), stateFile?: string, sleep?: (ms: number) => Promise<void>) {
  const file = stateFile ?? join((dirs[dirs.push(mkdtempSync(join(tmpdir(), 'fm-anchor-'))) - 1]!), 'anchor-state.json');
  const clock = createFakeClock();
  const logs: string[] = [];
  const make = (s = sleep ?? clock.sleep) => createAnchorQueue({ l1: fake.l1, stateFile: file, pollIntervalMs: 1000, pollLimitMs: 10_000, sleep: s, now: clock.now, log: (m) => logs.push(m) });
  return { fake, file, logs, q: make(), make };
}
const committed = (q: ReturnType<typeof rig>['q'], job: string) => vi.waitFor(() => expect(q.status(job)?.status).toBe('committed'));
const cell = async (fake: FakeL1) => parseReputation((await fake.l1.findReputationUnderLock())[0]!.data);
const updates = (fake: FakeL1) => fake.sent.filter((s) => s.kind === 'update');

describe('anchor queue', () => {
  it('creates the cell once, sends the anchor, and reports pending, then committed', async () => {
    const { fake, q } = rig();
    const hash = await q.anchor('job1', history(1));
    expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect(q.status('job1')).toEqual({ tx_hash: hash, status: 'pending' });
    await committed(q, 'job1');
    expect(q.status('job1')).toEqual({ tx_hash: hash, status: 'committed' });
    expect(fake.sent.map((s) => s.kind)).toEqual(['create', 'update']);
    expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 1 } }, receipt: { job_id: 'job1', verified: 1, failed: 0, cb_trips: 0 } });
  });

  it('a repeated anchor of the same job returns the earlier hash and sends nothing, before and after the commit', async () => {
    const { fake, q } = rig();
    const [a, b] = await Promise.all([q.anchor('job1', history(1)), q.anchor('job1', history(1))]);
    expect(b).toBe(a);
    expect(await q.anchor('job1', history(1))).toBe(a);
    await committed(q, 'job1');
    expect(await q.anchor('job1', history(1))).toBe(a);
    expect(updates(fake)).toHaveLength(1);
  });

  it('the next anchor is built only after the previous one is committed', async () => {
    const { fake, q } = rig();
    const [h1, h2] = await Promise.all([q.anchor('job1', history(1)), q.anchor('job2', history(2, 'w2'))]);
    expect(h2).not.toBe(h1);
    await committed(q, 'job2');
    // the fake refuses a plan made while an update is pending, so reaching here already proves it; the order says it too
    expect(fake.events.filter((e) => e !== 'plan:create' && e !== 'sent:create' && e !== 'committed:create')).toEqual(['plan:update', 'sent:update', 'committed:update', 'plan:update', 'sent:update', 'committed:update']);
    expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 1 }, w2: { verified: 1 } }, receipt: { job_id: 'job2' } });
  });

  it('a transaction the node forgets: cache cleared, cell read again, anchor rebuilt (the job counts once)', async () => {
    const { fake, q, logs } = rig();
    await q.anchor('job0', history(1));
    await committed(q, 'job0');
    fake.hideNext = 1;
    const lost = await q.anchor('job1', history(2));
    await vi.waitFor(() => expect(q.status('job1')).toMatchObject({ status: 'committed' }));
    const now = q.status('job1')!;
    expect(now.tx_hash).not.toBe(lost);
    expect(fake.resets).toBeGreaterThanOrEqual(1);
    expect(updates(fake)).toHaveLength(3);
    expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 2 } }, receipt: { job_id: 'job1' } });
    expect(await q.anchor('job1', history(2))).toBe(now.tx_hash);
    expect(logs.some((l) => l.includes('dropped'))).toBe(true);
  });

  it('logs one line per send and one per confirmation; a resend after a lost transaction logs "sent" again, "confirmed" once', async () => {
    const { fake, q, logs } = rig();
    const h0 = await q.anchor('job0', history(1));
    await committed(q, 'job0');
    const lines = (kind: string, job: string) => logs.filter((l) => l.startsWith(`anchor ${kind}: job ${job},`));
    expect(logs.filter((l) => l === 'reputation cell created')).toHaveLength(1);
    expect(lines('sent', 'job0')).toEqual([`anchor sent: job job0, transaction ${h0}`]);
    expect(lines('confirmed', 'job0')).toHaveLength(1);
    expect(lines('confirmed', 'job0')[0]).toMatch(new RegExp(`^anchor confirmed: job job0, transaction ${h0}, \\d+ ms$`));
    fake.hideNext = 1;
    const lost = await q.anchor('job1', history(2));
    await committed(q, 'job1');
    const now = q.status('job1')!.tx_hash;
    expect(now).not.toBe(lost);
    expect(lines('sent', 'job1')).toEqual([`anchor sent: job job1, transaction ${lost}`, `anchor sent: job job1, transaction ${now}`]);
    expect(lines('confirmed', 'job1')).toHaveLength(1);
    expect(lines('confirmed', 'job1')[0]).toContain(`transaction ${now},`);
  });

  it('the original commits late: its hash is recorded, nothing is sent again, no double count', async () => {
    const { fake, q } = rig();
    await q.anchor('job0', history(1));
    await committed(q, 'job0');
    fake.hideNext = 1;
    const original = await q.anchor('job1', history(2));
    fake.onReset = () => (fake.onReset = undefined, fake.commit(original));
    await committed(q, 'job1');
    expect(q.status('job1')).toEqual({ tx_hash: original, status: 'committed' });
    expect(updates(fake)).toHaveLength(2);
    expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 2 } }, receipt: { job_id: 'job1' } });
  });

  it('a send the node never saw is built again', async () => {
    const { fake, q } = rig();
    await q.anchor('job0', history(1));
    await committed(q, 'job0');
    fake.failNextSends = 1;
    await q.anchor('job1', history(2));
    await committed(q, 'job1');
    expect(updates(fake)).toHaveLength(2);
    expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 2 } } });
  });

  it('gives up after the attempts and reports the failure; the job can be asked again', async () => {
    const { fake, q } = rig();
    await q.anchor('job0', history(1));
    await committed(q, 'job0');
    fake.failNextSends = 3;
    await expect(q.anchor('job1', history(2))).rejects.toThrow('not committed after 3 attempts');
    expect(q.status('job1')).toBeUndefined();
    await q.anchor('job1', history(2));
    await committed(q, 'job1');
  });

  describe('restart', () => {
    it('keeps the hash of the last send on disk, follows it, and builds the next anchor only after it is committed', async () => {
      const first = rig();
      await first.q.anchor('job0', history(1));
      await committed(first.q, 'job0');
      // a process that dies while its anchor is pending: its sleep never returns
      const dying = first.make(() => new Promise(() => {}));
      const sent = await dying.anchor('job1', history(2));
      expect(JSON.parse(readFileSync(first.file, 'utf8')).jobs.job1).toMatchObject({ status: 'pending', hash: sent });

      const again = first.make();
      expect(again.status('job1')).toEqual({ tx_hash: sent, status: 'pending' });
      expect(await again.anchor('job1', history(2))).toBe(sent); // asked again after the restart: the same hash
      await again.anchor('job2', history(3, 'w3'));
      await committed(again, 'job2');
      expect(again.status('job1')?.status).toBe('committed');
      expect(updates(first.fake)).toHaveLength(3);
      expect(await cell(first.fake)).toMatchObject({ workers: { w1: { verified: 2 }, w3: { verified: 1 } }, receipt: { job_id: 'job2' } });
    });

    it('resume() follows the transaction that was in flight', async () => {
      const first = rig();
      await first.q.anchor('job0', history(1));
      await committed(first.q, 'job0');
      const dying = first.make(() => new Promise(() => {}));
      await dying.anchor('job1', history(2));
      const again = first.make();
      again.resume();
      await committed(again, 'job1');
    });

    it('a restart after a late commit does not send the job twice', async () => {
      const first = rig();
      await first.q.anchor('job0', history(1));
      await committed(first.q, 'job0');
      first.fake.hideNext = 1;
      const dying = first.make(() => new Promise(() => {}));
      const original = await dying.anchor('job1', history(2));
      first.fake.commit(original); // it committed after all, while we were down; the node answered "unknown" before
      const again = first.make();
      await again.anchor('job2', history(3));
      await committed(again, 'job2');
      expect(updates(first.fake)).toHaveLength(3);
      expect(await cell(first.fake)).toMatchObject({ workers: { w1: { verified: 3 } } });
    });
  });

  describe('Reputation Cell identity', () => {
    it('after a restart the saved Type ID is used: no second cell', async () => {
      const first = rig();
      await first.q.anchor('job0', history(1));
      await committed(first.q, 'job0');
      const again = first.make();
      await again.anchor('job1', history(2));
      await committed(again, 'job1');
      expect(first.fake.sent.filter((s) => s.kind === 'create')).toHaveLength(1);
      expect(first.fake.reputationCount()).toBe(1);
    });

    it('id and hash are saved before the creation is sent; a restart waits for it instead of creating a second cell', async () => {
      const first = rig();
      const dying = first.make(() => new Promise(() => {}));
      void dying.anchor('job0', history(1)).catch(() => {});
      await vi.waitFor(() => expect(first.fake.sent).toHaveLength(1));
      const saved = JSON.parse(readFileSync(first.file, 'utf8'));
      expect(saved.type_id).toMatch(/^0x/);
      expect(saved.creating).toBe(first.fake.sent[0]!.hash);
      const again = first.make();
      await again.anchor('job0', history(1));
      await committed(again, 'job0');
      expect(first.fake.sent.filter((s) => s.kind === 'create')).toHaveLength(1);
    });

    it('without a saved id a cell under the coordinator lock is taken, not duplicated', async () => {
      const fake = createFakeL1();
      fake.putReputation(ph(77), JSON.stringify({ v: 1, kind: 'framemesh-reputation', workers: { w1: { verified: 5, failed: 0, cb_trips: 0 }, w2: { verified: 0, failed: 0, cb_trips: 0 }, w3: { verified: 0, failed: 0, cb_trips: 0 } }, receipt: null }));
      const { q } = rig(fake);
      await q.anchor('job1', history(1));
      await committed(q, 'job1');
      expect(fake.sent.map((s) => s.kind)).toEqual(['update']);
      expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 6 } } });
    });

    it('several candidate cells or foreign data under our Type ID stop the anchor before anything is sent', async () => {
      const two = createFakeL1();
      two.putReputation(ph(1), '{}');
      two.putReputation(ph(2), '{}');
      await expect(rig(two).q.anchor('job1', history(1))).rejects.toThrow('several Type ID cells');
      const foreign = createFakeL1();
      foreign.putReputation(ph(1), '{"someone":"else"}');
      await expect(rig(foreign).q.anchor('job1', history(1))).rejects.toThrow('does not hold our data');
      expect(two.sent.length + foreign.sent.length).toBe(0);
    });
  });
});

describe('anchor queue: a job is never counted twice', () => {
  /** job0 anchored, then job1's first send is accepted but throws and the node never answers for it */
  async function lostOriginal() {
    const r = rig();
    await r.q.anchor('job0', history(1));
    await committed(r.q, 'job0');
    r.fake.hideNext = 1;
    r.fake.acceptThenThrow = 1;
    r.fake.failNextSends = 2; // the two rebuilds are never seen by the node either
    return { ...r, failure: r.q.anchor('job1', history(2)) };
  }

  it('the original commits late after the queue gave up, another job goes on top, the first is asked again: counted once', async () => {
    const { fake, q, failure } = await lostOriginal();
    await expect(failure).rejects.toThrow('not committed after 3 attempts');
    const h1 = fake.sent.filter((s) => s.kind === 'update')[1]!.hash; // job0 is the first update
    expect(q.status('job1')).toBeUndefined();
    fake.commit(h1); // late
    await q.anchor('job2', history(3, 'w2'));
    await committed(q, 'job2');
    expect(await q.anchor('job1', history(2))).toBe(h1);
    expect(q.status('job1')).toEqual({ tx_hash: h1, status: 'committed' });
    expect(updates(fake)).toHaveLength(3); // job0, the lost original (the rebuilds never reached the node), job2
    expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 2 }, w2: { verified: 1 } }, receipt: { job_id: 'job2' } });
  });

  it('the original commits late before any other job: asked again, it is recorded, nothing is sent', async () => {
    const { fake, q, failure } = await lostOriginal();
    await expect(failure).rejects.toThrow();
    const h1 = fake.sent.filter((s) => s.kind === 'update')[1]!.hash;
    fake.commit(h1);
    const before = fake.sent.length;
    expect(await q.anchor('job1', history(2))).toBe(h1);
    expect(fake.sent.length).toBe(before);
    expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 2 } } });
  });

  it('a send that throws after the node took it, with polls failing meanwhile, is not rebuilt: it commits', async () => {
    const { fake, q } = rig();
    await q.anchor('job0', history(1));
    await committed(q, 'job0');
    fake.acceptThenThrow = 1;
    fake.failPolls = 2;
    const hash = await q.anchor('job1', history(2));
    await committed(q, 'job1');
    expect(q.status('job1')).toEqual({ tx_hash: hash, status: 'committed' });
    expect(updates(fake)).toHaveLength(2);
    expect(await cell(fake)).toMatchObject({ workers: { w1: { verified: 2 } } });
  });

  it('no job is forgotten: after more than 256 anchors the first one asked again returns its hash and sends nothing', async () => {
    const fake = createFakeL1({ commitAtPoll: 1 });
    const { q } = rig(fake);
    const first = await q.anchor('job-0', history(1));
    for (let i = 1; i <= 260; i++) {
      await q.anchor(`job-${i}`, history(i + 1));
      await committed(q, `job-${i}`);
    }
    const sent = fake.sent.length;
    expect(await q.anchor('job-0', history(1))).toBe(first);
    expect(fake.sent.length).toBe(sent);
    expect((await cell(fake)).workers.w1.verified).toBe(261);
  }, 60_000);
});

describe('anchor queue: status poll failures are never read as "not committed"', () => {
  it('a send error on the cell creation with the polls failing meanwhile is not judged by one poll: no second cell', async () => {
    const { fake, q } = rig();
    fake.acceptThenThrow = 1; // the creation is taken by the node, the send throws
    fake.failPolls = 2;
    await q.anchor('job1', history(1));
    await committed(q, 'job1');
    expect(fake.sent.filter((s) => s.kind === 'create')).toHaveLength(1);
    expect(fake.reputationCount()).toBe(1);
  });

  it('a repeat for a job whose original committed late, with a failing poll, fails the attempt instead of counting the job again', async () => {
    const r = rig();
    await r.q.anchor('job0', history(1));
    await committed(r.q, 'job0');
    r.fake.hideNext = 1;
    r.fake.acceptThenThrow = 1;
    r.fake.failNextSends = 2;
    await expect(r.q.anchor('job1', history(2))).rejects.toThrow();
    const h1 = r.fake.sent.filter((s) => s.kind === 'update')[1]!.hash;
    r.fake.commit(h1); // late
    await r.q.anchor('job2', history(3, 'w2'));
    await committed(r.q, 'job2');
    const sent = r.fake.sent.length;
    r.fake.failPolls = 1;
    await expect(r.q.anchor('job1', history(2))).rejects.toThrow('does not answer');
    expect(r.fake.sent.length).toBe(sent);
    expect(await r.q.anchor('job1', history(2))).toBe(h1);
    expect(await cell(r.fake)).toMatchObject({ workers: { w1: { verified: 2 }, w2: { verified: 1 } } });
  });

  it('a receipt of the job with no committed recorded transaction (an older state file) is an error, nothing is sent', async () => {
    const r = rig();
    await r.q.anchor('job0', history(1));
    await committed(r.q, 'job0');
    await r.q.anchor('job1', history(2));
    await committed(r.q, 'job1');
    const state = JSON.parse(readFileSync(r.file, 'utf8'));
    delete state.jobs.job1; // restored from a copy older than the anchor
    writeFileSync(r.file, JSON.stringify(state));
    const sent = r.fake.sent.length;
    await expect(r.make().anchor('job1', history(2))).rejects.toThrow('none of its recorded transactions is committed');
    expect(r.fake.sent.length).toBe(sent);
  });
});
