import { describe, expect, it } from 'vitest';
import { merkleRoot } from '@framemesh/protocol';
import type { Hex, JobEvent, Verdict, WorkerId } from '@framemesh/protocol';
import { applyJob, buildAnchorJob, emptyReputation, encodeReputation, MAX_REPUTATION_BYTES, parseReputation } from './reputation.ts';

const ph = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
/** the events the engine emits for one frame, in its order */
const frame = (k: number, worker: WorkerId, hash: Hex, verdict: Verdict): JobEvent[] => [
  { ts: 1, type: 'frame_assigned', k, worker },
  { ts: 1, type: 'frame_encrypted', k, worker, invoice: 'inv', payment_hash: hash, nonce: ph(1), aad: 'a' },
  { ts: 1, type: 'frame_paid', k, preimage: ph(2), fee: 1, payment_ms: 1 },
  { ts: 1, type: 'frame_verified', k, ssim: 1, tile_score: 1, laplace_ratio: 1, verify_ms: 1, verdict },
];

describe('buildAnchorJob', () => {
  it('counts per worker and takes the merkle root from @framemesh/protocol over the payment hashes in payment order', async () => {
    const history: JobEvent[] = [
      ...frame(0, 'w1', ph(10), 'PASS'),
      ...frame(2, 'w2', ph(12), 'SSIM_FAIL'),
      { ts: 1, type: 'circuit_breaker', k: 2, worker: 'w2', reason: 'SSIM_FAIL', loss: 5 },
      ...frame(1, 'w3', ph(11), 'PASS'),
      ...frame(2, 'w3', ph(13), 'PASS'), // the failed frame again, paid again, by another worker
      { ts: 1, type: 'job_done' },
    ];
    const job = await buildAnchorJob('job1', history);
    expect(job.receipt).toEqual({ job_id: 'job1', verified: 3, failed: 1, cb_trips: 1, merkle_root: await merkleRoot([ph(10), ph(12), ph(11), ph(13)]) });
    expect(job.deltas).toEqual({
      w1: { verified: 1, failed: 0, cb_trips: 0 },
      w2: { verified: 0, failed: 1, cb_trips: 1 },
      w3: { verified: 2, failed: 0, cb_trips: 0 },
    });
  });

  it('a verdict is credited to the worker of the paid attempt, not to whoever was assigned last', async () => {
    const history: JobEvent[] = [
      { ts: 1, type: 'frame_assigned', k: 0, worker: 'w1' },
      { ts: 1, type: 'frame_encrypted', k: 0, worker: 'w1', invoice: 'i', payment_hash: ph(1), nonce: ph(1), aad: 'a' },
      { ts: 1, type: 'frame_assigned', k: 0, worker: 'w2' }, // the frame was handed on while the first attempt is being paid
      { ts: 1, type: 'frame_paid', k: 0, preimage: ph(2), fee: 1, payment_ms: 1 },
      { ts: 1, type: 'frame_verified', k: 0, ssim: 1, tile_score: 1, laplace_ratio: 1, verify_ms: 1, verdict: 'PASS' },
    ];
    expect((await buildAnchorJob('j', history)).deltas).toMatchObject({ w1: { verified: 1 }, w2: { verified: 0 } });
  });

  it('the root depends on the payment order, and an empty job has the protocol empty root', async () => {
    const a = await buildAnchorJob('j', [...frame(0, 'w1', ph(1), 'PASS'), ...frame(1, 'w1', ph(2), 'PASS')]);
    const b = await buildAnchorJob('j', [...frame(1, 'w1', ph(2), 'PASS'), ...frame(0, 'w1', ph(1), 'PASS')]);
    expect(a.receipt.merkle_root).not.toBe(b.receipt.merkle_root);
    expect((await buildAnchorJob('j', [])).receipt.merkle_root).toBe(await merkleRoot([]));
  });

  it('HASH_MISMATCH is our own bug and counts for nobody', async () => {
    const job = await buildAnchorJob('j', frame(0, 'w1', ph(1), 'HASH_MISMATCH'));
    expect(job.receipt).toMatchObject({ verified: 0, failed: 0 });
  });
});

describe('cell data', () => {
  it('applyJob adds the job once to the counters it is given and replaces the receipt', async () => {
    const job = await buildAnchorJob('j1', frame(0, 'w1', ph(1), 'PASS'));
    const once = applyJob(emptyReputation(), job);
    const twice = applyJob(once, { ...job, receipt: { ...job.receipt, job_id: 'j2' } });
    expect(once.workers.w1.verified).toBe(1);
    expect(twice.workers.w1.verified).toBe(2);
    expect(twice.receipt?.job_id).toBe('j2');
    expect(parseReputation(encodeReputation(twice))).toEqual(twice);
  });

  it('stays far below the bound, and refuses counters that are not safe integers', async () => {
    const full = emptyReputation();
    for (const w of ['w1', 'w2', 'w3'] as const) full.workers[w] = { verified: Number.MAX_SAFE_INTEGER, failed: Number.MAX_SAFE_INTEGER, cb_trips: Number.MAX_SAFE_INTEGER };
    full.receipt = { job_id: 'x'.repeat(64), verified: Number.MAX_SAFE_INTEGER, failed: 0, cb_trips: 0, merkle_root: ph(1) };
    expect(Buffer.byteLength(encodeReputation(full))).toBeLessThan(MAX_REPUTATION_BYTES);
    const job = await buildAnchorJob('j', frame(0, 'w1', ph(1), 'PASS'));
    expect(() => encodeReputation(applyJob(full, job))).toThrow('overflow');
  });

  it('parse refuses data that is not ours', () => {
    for (const bad of ['', 'nope', '{}', '{"v":1}', JSON.stringify({ ...emptyReputation(), kind: 'other' }), JSON.stringify({ ...emptyReputation(), receipt: { job_id: 'j' } })]) {
      expect(() => parseReputation(bad)).toThrow();
    }
  });
});
