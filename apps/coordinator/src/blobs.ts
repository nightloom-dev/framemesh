// Encrypted frames (ct||tag) held in memory, tied to attempts (docs/modules/coordinator-http.md).
// Life of a blob: PUT by the assigned worker (pending, one per worker) -> frame_ready (claimed: a later PUT cannot
// swap it) -> the payment agent's `check` returns the payment hash (bound to the attempt, served by hash).
// Claimed and bound blobs are pinned until the attempt's verdict is known or its assignment is dropped: eviction
// never takes them, so a paid frame is always verified against the ciphertext that was paid for.
import { MAX_FRAME_PIXELS } from '@framemesh/protocol';
import type { Hex, WorkerId } from '@framemesh/protocol';
import type { Payments } from './core.ts';
import type { BlobStore } from './payments.ts';

/** Largest PNG the contract admits (16-bit RGBA at MAX_FRAME_PIXELS, plus headers) and the 16-byte GCM tag. */
export const MAX_BLOB_BYTES = MAX_FRAME_PIXELS * 8 + 64 * 1024 + 16;
/** Memory bound of the whole store; unpinned blobs (finished attempts, pending uploads) go oldest first. */
export const MAX_STORE_BYTES = 256 * 1024 * 1024;

export interface FrameBlobs extends BlobStore {
  /** worker's PUT: replaces its pending blob (a worker holds one). false = only pinned data is left, nothing stored */
  put(job_id: string, k: number, worker: WorkerId, data: Uint8Array): boolean;
  /** frame_ready: freezes and pins the pending blob, remembering the invoice it was announced with */
  claim(job_id: string, k: number, worker: WorkerId, invoice: string): 'claimed' | 'duplicate' | 'none';
  /** the claimed blob (of this invoice) becomes the blob of the attempt; throws when it is not there */
  bind(job_id: string, k: number, worker: WorkerId, payment_hash: Hex, invoice: string): void;
  /** forget the claimed blob of this invoice (the attempt was refused or the check failed) */
  discard(job_id: string, k: number, worker: WorkerId, invoice: string): void;
  /** the verdict of the attempt is known: its blob may be evicted again */
  unpin(job_id: string, k: number, payment_hash: Hex): void;
  /** a new assignment: drops pending and claimed blobs of the worker and of the frame, unpins earlier attempts */
  release(job_id: string, k: number, worker: WorkerId): void;
  /** the job ended: its pending and claimed blobs go, its bound ones are unpinned (and stay readable until evicted) */
  finish(job_id: string): void;
  /** blob of an attempt, synchronously (HTTP) */
  read(job_id: string, k: number, payment_hash: Hex): Uint8Array | undefined;
  readonly bytes: number;
}

interface Item {
  data: Uint8Array;
  pinned: boolean;
  /** claimed: the invoice of the frame_ready it belongs to */
  invoice?: string;
}

export function createFrameBlobs(maxBytes = MAX_STORE_BYTES): FrameBlobs {
  // Map keeps insertion order: the first key is the oldest. Job ids and hashes never contain `|`.
  const items = new Map<string, Item>();
  let total = 0;
  const drop = (key: string) => {
    const old = items.get(key);
    if (old) {
      total -= old.data.length;
      items.delete(key);
    }
    return old;
  };
  const pending = (j: string, k: number, w: WorkerId) => `p|${j}|${k}|${w}`;
  const claimed = (j: string, k: number, w: WorkerId) => `c|${j}|${k}|${w}`;
  const bound = (j: string, k: number, h: string) => `b|${j}|${k}|${h}`;

  const read = (j: string, k: number, h: Hex) => items.get(bound(j, k, h))?.data;
  return {
    put(j, k, w, data) {
      const key = pending(j, k, w);
      drop(key);
      for (const [oldest, it] of items) {
        if (total + data.length <= maxBytes) break;
        if (!it.pinned) drop(oldest);
      }
      if (total + data.length > maxBytes) return false;
      items.set(key, { data, pinned: false });
      total += data.length;
      return true;
    },
    claim(j, k, w, invoice) {
      if (items.has(claimed(j, k, w))) return 'duplicate';
      const it = items.get(pending(j, k, w));
      if (!it) return 'none';
      items.delete(pending(j, k, w));
      items.set(claimed(j, k, w), { data: it.data, pinned: true, invoice });
      return 'claimed';
    },
    bind(j, k, w, h, invoice) {
      const it = items.get(claimed(j, k, w));
      if (!it || it.invoice !== invoice) throw new Error(`no claimed blob of this invoice for job ${j} frame ${k}`);
      items.delete(claimed(j, k, w));
      items.set(bound(j, k, h), { data: it.data, pinned: true });
    },
    discard(j, k, w, invoice) {
      if (items.get(claimed(j, k, w))?.invoice === invoice) drop(claimed(j, k, w));
    },
    unpin(j, k, h) {
      const it = items.get(bound(j, k, h));
      if (it) it.pinned = false;
    },
    release(j, k, w) {
      for (const [key, it] of [...items]) {
        const [kind, job, frame, who] = key.split('|');
        if (kind === 'b') {
          if (job === j && frame === String(k)) it.pinned = false;
        } else if (who === w || (job === j && frame === String(k))) drop(key);
      }
    },
    finish(j) {
      for (const [key, it] of [...items]) {
        const [kind, job] = key.split('|');
        if (job !== j) continue;
        if (kind === 'b') it.pinned = false;
        else drop(key);
      }
    },
    read,
    get: async (j, k, h) => read(j, k, h),
    get bytes() {
      return total;
    },
  };
}

/**
 * Around the payment agent: `check` ties the claimed blob to the payment hash it returns (or forgets it, also when
 * the check throws), `verify` releases the pin once the verdict is known.
 */
export function bindBlobs(inner: Payments, blobs: FrameBlobs): Payments {
  return {
    ...inner,
    async check(draft) {
      const { job_id, k, worker, invoice } = draft;
      let r: Awaited<ReturnType<Payments['check']>>;
      try {
        r = await inner.check(draft);
      } catch (err) {
        blobs.discard(job_id, k, worker, invoice);
        throw err;
      }
      // a job that ended meanwhile has lost the claim (`finish`), so a late answer binds nothing and pins nothing
      if (r.ok) blobs.bind(job_id, k, worker, r.payment_hash, invoice);
      else blobs.discard(job_id, k, worker, invoice);
      return r;
    },
    async verify(attempt, preimage) {
      try {
        return await inner.verify(attempt, preimage);
      } finally {
        blobs.unpin(attempt.job_id, attempt.k, attempt.payment_hash);
      }
    },
  };
}
