import { describe, expect, it } from 'vitest';
import type { Hex } from '@framemesh/protocol';
import { bindBlobs, createFrameBlobs } from './blobs.ts';
import type { Payments } from './core.ts';

const H = `0x${'ab'.repeat(32)}` as Hex;
const bytes = (n: number, v = 0) => new Uint8Array(n).fill(v);

describe('frame blobs', () => {
  it('pending, claimed and bound are separate: a PUT after the claim cannot change the attempt\'s blob', async () => {
    const b = createFrameBlobs();
    expect(b.claim('j', 0, 'w1', 'i')).toBe('none');
    b.put('j', 0, 'w1', new Uint8Array([1]));
    expect(b.read('j', 0, H)).toBeUndefined();
    expect(b.claim('j', 0, 'w1', 'i')).toBe('claimed');
    b.put('j', 0, 'w1', new Uint8Array([2]));
    expect(b.claim('j', 0, 'w1', 'i')).toBe('duplicate');
    b.bind('j', 0, 'w1', H, 'i');
    expect([...(await b.get('j', 0, H))!]).toEqual([1]);
    expect(await b.get('j', 1, H)).toBeUndefined(); // "no blob" is undefined, not an error
    expect(() => b.bind('j', 0, 'w1', H, 'i')).toThrow(); // nothing claimed any more
  });

  it('a claim belongs to its invoice: a stale check cannot bind the blob of a newer assignment', () => {
    const b = createFrameBlobs();
    b.put('j', 0, 'w1', bytes(4));
    b.claim('j', 0, 'w1', 'new');
    expect(() => b.bind('j', 0, 'w1', H, 'old')).toThrow();
    b.discard('j', 0, 'w1', 'old');
    expect(b.claim('j', 0, 'w1', 'new')).toBe('duplicate'); // still claimed
    b.bind('j', 0, 'w1', H, 'new');
    expect(b.read('j', 0, H)?.length).toBe(4);
  });

  it('a new assignment starts clean: pending and claimed blobs of the worker and of the frame are dropped', () => {
    const b = createFrameBlobs();
    b.put('j', 0, 'w1', bytes(4));
    b.claim('j', 0, 'w1', 'i');
    b.put('j', 1, 'w1', bytes(4));
    b.put('j', 2, 'w2', bytes(4));
    b.release('j', 3, 'w1'); // w1 moves on to frame 3: its leftovers go
    expect(b.bytes).toBe(4);
    b.release('j', 2, 'w3'); // frame 2 goes to another worker: w2's upload for it goes
    expect(b.bytes).toBe(0);
    b.put('j', 0, 'w1', bytes(4));
    expect(b.claim('j', 0, 'w1', 'i2')).toBe('claimed');
  });

  it('finish: pending and claimed blobs of the job go, bound ones are unpinned and stay readable', () => {
    const b = createFrameBlobs(100);
    b.put('j', 0, 'w1', bytes(30));
    b.claim('j', 0, 'w1', 'i');
    b.bind('j', 0, 'w1', H, 'i');
    b.put('j', 1, 'w2', bytes(30));
    b.claim('j', 1, 'w2', 'i2');
    b.put('j', 2, 'w3', bytes(30));
    b.put('other', 0, 'w1', bytes(5));
    b.finish('j');
    expect(b.read('j', 0, H)?.length).toBe(30);
    expect(b.bytes).toBe(35);
    expect(b.put('x', 0, 'w1', bytes(100))).toBe(true); // nothing of 'j' is pinned
    b.release('j', 0, 'w1'); // also: a new assignment of a frame unpins its earlier attempts
  });

  it('eviction takes unpinned blobs oldest first and never claimed or bound ones; a PUT with nothing to evict is refused', () => {
    const b = createFrameBlobs(100);
    b.put('j', 0, 'w1', bytes(40, 1));
    b.claim('j', 0, 'w1', 'i');
    b.bind('j', 0, 'w1', H, 'i'); // bound, pinned (no verdict yet)
    expect(b.put('j', 1, 'w2', bytes(40, 2))).toBe(true);
    expect(b.put('j', 1, 'w2', bytes(50, 3))).toBe(true); // replaces the worker's pending blob: one per worker
    expect(b.bytes).toBe(90);
    expect(b.put('j', 2, 'w3', bytes(40))).toBe(true); // the unpinned pending blob of w2 is evicted
    expect(b.bytes).toBe(80);
    expect(b.put('j', 3, 'w3', bytes(70))).toBe(false); // nothing evictable... except its own old one, still no room
    expect(b.read('j', 0, H)?.[0]).toBe(1);
    b.unpin('j', 0, H);
    expect(b.put('j', 3, 'w3', bytes(70))).toBe(true); // the verdict is known: the old blob may go
    expect(b.read('j', 0, H)).toBeUndefined();
  });

  it('bindBlobs: ties the claimed blob to the hash, forgets it on a refusal and on a throw, unpins at the verdict', async () => {
    const b = createFrameBlobs();
    const d = { job_id: 'j', k: 0, worker: 'w1' as const, invoice: 'i' } as never;
    const inner = {
      check: async () => ({ ok: true as const, payment_hash: H }),
      verify: async () => { throw new Error('bug'); },
    } as unknown as Payments;
    b.put('j', 0, 'w1', bytes(4));
    b.claim('j', 0, 'w1', 'i');
    const wrapped = bindBlobs(inner, b);
    await wrapped.check(d);
    expect(b.read('j', 0, H)?.length).toBe(4);
    await expect(wrapped.verify({ job_id: 'j', k: 0, payment_hash: H } as never, H)).rejects.toThrow('bug');
    expect(b.put('j', 5, 'w2', bytes(1))).toBe(true);
    // refusal
    b.put('j', 1, 'w1', bytes(4));
    b.claim('j', 1, 'w1', 'i');
    await bindBlobs({ check: async () => ({ ok: false as const }) } as unknown as Payments, b).check({ ...(d as object), k: 1 } as never);
    // a throw: the claim does not stay behind
    b.put('j', 2, 'w1', bytes(4));
    b.claim('j', 2, 'w1', 'i');
    await expect(bindBlobs({ check: async () => { throw new Error('rpc'); } } as unknown as Payments, b).check({ ...(d as object), k: 2 } as never)).rejects.toThrow('rpc');
    b.put('j', 2, 'w1', bytes(4));
    expect(b.claim('j', 2, 'w1', 'i')).toBe('claimed');
  });
});
