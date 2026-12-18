import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AbortedError, type JobSource } from '../source/types.ts';
import { createCheckStore } from './store.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const h = ('0x' + 'ab'.repeat(32)) as `0x${string}`;
const attempt = { payment_hash: h, preimage: '0x' + '11'.repeat(32), nonce: '0x00', aad: '0x00' } as never;
const refsJson = { ref_png: '', tile_png: '', x: 0, y: 0 } as never;
const src = (blob: () => Promise<Uint8Array>, refs: () => Promise<unknown>) => ({ blob: vi.fn(blob), refs: vi.fn(refs) }) as unknown as JobSource & { blob: ReturnType<typeof vi.fn>; refs: ReturnType<typeof vi.fn> };
const aborted = () => Promise.reject(new AbortedError());
const ct = () => Promise.resolve(new Uint8Array([1, 2]));
const flush = () => vi.advanceTimersByTimeAsync(10_000);

describe('checkStore: source cancellation', () => {
  it('blob loaded, refs cancelled: a new source does not request the blob', async () => {
    const store = createCheckStore();
    const a = src(ct, aborted);
    store.verify(a, 0, attempt);
    await flush();
    const b = src(ct, () => Promise.resolve(refsJson));
    store.verify(b, 0, attempt);
    await flush();
    expect(a.blob).toHaveBeenCalledTimes(1);
    expect(b.blob).not.toHaveBeenCalled();
    expect(b.refs).toHaveBeenCalled();
  });

  it('blob cancelled: a new source requests it again; no frame error', async () => {
    const store = createCheckStore();
    store.loadBlob(src(aborted, aborted), 0, attempt);
    await flush();
    expect(store.get(h)).toBeUndefined();
    const b = src(ct, aborted);
    store.loadBlob(b, 0, attempt);
    await flush();
    expect(b.blob).toHaveBeenCalledTimes(1);
    expect(store.get(h)?.blob).toHaveLength(2);
  });

  it('a late cancellation of the old source (after the new one starts) does not erase the new check', async () => {
    const store = createCheckStore();
    let lateAbort!: () => void;
    const a = src(ct, () => new Promise((_, r) => (lateAbort = () => r(new AbortedError()))));
    store.verify(a, 0, attempt);
    await flush();
    const b = src(ct, () => Promise.resolve(refsJson));
    store.verify(b, 0, attempt); // the new source starts while the old one is still waiting
    await flush();
    lateAbort();
    await flush();
    store.verify(b, 0, attempt); // the next event from the same source: the check is not duplicated
    await flush();
    expect(b.refs).toHaveBeenCalledTimes(1);
    expect(b.blob).not.toHaveBeenCalled();
  });
});

describe('checkStore: blob in flight on the old source', () => {
  it('a new source requests its own blob; a late cancellation of the old one does not erase its entry', async () => {
    const store = createCheckStore();
    let lateAbort!: () => void;
    const a = src(() => new Promise((_, r) => (lateAbort = () => r(new AbortedError()))), aborted);
    store.loadBlob(a, 0, attempt);
    const b = src(ct, aborted);
    store.loadBlob(b, 0, attempt);
    await flush();
    lateAbort();
    await flush();
    expect(b.blob).toHaveBeenCalledTimes(1);
    expect(store.get(h)?.blob).toHaveLength(2);
    const c = src(ct, aborted);
    store.verify(c, 0, attempt); // blob already loaded: not requested
    await flush();
    expect(c.blob).not.toHaveBeenCalled();
  });
});

describe('checkStore: real error', () => {
  for (const [name, err] of [['timeout', new Error('request timed out')], ['HTTP', new Error('HTTP 500')]] as const) {
    it(`${name}: the frame error is recorded, a repeated loadBlob/verify does not request the blob`, async () => {
      const store = createCheckStore();
      const s = src(() => Promise.reject(err), ct);
      store.loadBlob(s, 0, attempt);
      store.verify(s, 0, attempt);
      await flush();
      expect(store.get(h)?.error).toBe(err.message);
      store.loadBlob(s, 0, attempt);
      store.verify(s, 0, attempt);
      await flush();
      expect(s.blob).toHaveBeenCalledTimes(1);
    });
  }
});

describe('checkStore: finished check and a new source', () => {
  it('the old source error is cleared once the new one loads the blob', async () => {
    const store = createCheckStore();
    store.loadBlob(src(() => Promise.reject(new Error('request timed out')), ct), 0, attempt);
    await flush();
    expect(store.get(h)?.error).toBe('request timed out');
    store.loadBlob(src(ct, ct), 0, attempt);
    await flush();
    expect(store.get(h)).toEqual({ blob: new Uint8Array([1, 2]), error: undefined });
  });

  it('verdict present: a new source requests neither blob nor refs', async () => {
    const store = createCheckStore();
    const a = src(ct, () => Promise.resolve(refsJson));
    store.verify(a, 0, attempt);
    await flush();
    await vi.waitFor(() => expect(store.get(h)?.result?.verdict).toBe('HASH_MISMATCH'));
    const b = src(ct, () => Promise.resolve(refsJson));
    store.verify(b, 0, attempt);
    await flush();
    expect(b.blob).not.toHaveBeenCalled();
    expect(b.refs).not.toHaveBeenCalled();
  });

  it('refs error: the same source does not retry (neither the request nor the 5 retries), a new one tries again', async () => {
    const store = createCheckStore();
    const a = src(ct, () => Promise.reject(new Error('request timed out')));
    store.verify(a, 0, attempt);
    await flush();
    expect(store.get(h)?.error).toBe('request timed out');
    store.verify(a, 0, attempt);
    await flush();
    expect(a.refs).toHaveBeenCalledTimes(1);
    const b = src(ct, () => Promise.resolve(refsJson));
    store.verify(b, 0, attempt);
    await flush();
    expect(b.refs).toHaveBeenCalledTimes(1);
    expect(b.blob).not.toHaveBeenCalled();
  });

  it('refs never appeared: the same source does not restart the 5-retry loop', async () => {
    const store = createCheckStore();
    const a = src(ct, () => Promise.resolve(null));
    store.verify(a, 0, attempt);
    await flush();
    expect(a.refs).toHaveBeenCalledTimes(6);
    expect(store.get(h)?.error).toMatch(/not available/);
    store.verify(a, 0, attempt);
    await flush();
    expect(a.refs).toHaveBeenCalledTimes(6);
  });
});
