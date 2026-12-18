import { encodePng } from '@framemesh/protocol';
import { fixtures } from '@framemesh/protocol/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { jobReducer, initialJobView } from '../state/job.ts';
import type { JobSource } from '../source/types.ts';
import { cellState, framesSeen, mosaicPixels, paymentRows, pngSize, posterPng, progress, verdictMismatch } from './logic.ts';
import { createCheckStore } from './store.ts';

const ev = fixtures.events;
const paid = [ev.frame_assigned, ev.frame_encrypted, ev.frame_paid].reduce(jobReducer, initialJobView);
const a = paid.frames[ev.frame_paid.k]!.at(-1)!;

describe('verdictMismatch', () => {
  it('mismatch only when both verdicts are known and differ', () => {
    expect(verdictMismatch('PASS', 'GCM_AUTH_FAIL')).toBe(true);
    expect(verdictMismatch('PASS', 'PASS')).toBe(false);
    expect(verdictMismatch('PASS', undefined)).toBe(false);
    expect(verdictMismatch(undefined, 'PASS')).toBe(false);
  });
});

describe('cellState / progress / rows', () => {
  it('states by attempt stage', () => {
    expect(cellState({ worker: a.worker, assigned_ts: 0 })).toBe('assigned');
    expect(cellState({ ...a, preimage: undefined })).toBe('encrypted');
    expect(cellState(a)).toBe('paid');
    expect(cellState(a, 'PASS')).toBe('verified');
    expect(cellState(a, 'GCM_AUTH_FAIL')).toBe('failed');
    expect(cellState({ ...a, preimage: undefined }, 'PASS')).toBe('encrypted');
  });
  it('progress: done only on a browser PASS of the latest attempt; a check error is failed; the server verdict is not trusted', () => {
    expect(progress(paid.frames, () => ({ result: { verdict: 'PASS' } }))).toEqual({ done: 1, failed: 0, total: ev.frame_paid.k + 1 });
    expect(progress(paid.frames, () => ({ result: { verdict: 'SSIM_FAIL' } })).done).toBe(0);
    const serverPass = { [ev.frame_paid.k]: [{ ...a, verdict: 'PASS' as const }] };
    expect(progress(serverPass, () => ({ error: 'refs unavailable' }))).toMatchObject({ done: 0, failed: 1 });
    expect(progress(serverPass, () => undefined)).toMatchObject({ done: 0, failed: 0 });
    const unpaid = { [ev.frame_paid.k]: [{ ...a, preimage: undefined }] };
    expect(progress(unpaid, () => ({ result: { verdict: 'PASS' } })).done).toBe(0);
  });
  it('framesSeen: max k + 1, gaps count; no events gives 0', () => {
    expect(framesSeen({})).toBe(0);
    expect(framesSeen({ 0: [a] })).toBe(1);
    expect(framesSeen({ 2: [a], 7: [a] })).toBe(8);
  });
  it('one log row per paid attempt', () => {
    const rows = paymentRows(paid.frames, () => undefined);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.hashOk).toBeNull();
  });
});

describe('mosaicPixels', () => {
  it('fills every pixel opaquely from ct bytes', () => {
    const px = mosaicPixels(new Uint8Array([10, 20, 30, 40]), 2, 2);
    expect(px).toHaveLength(16);
    expect(px[0]).toBe(10);
    expect(px[3]).toBe(255);
  });
});

describe('check store', () => {
  const mk = (): JobSource & { refs: ReturnType<typeof vi.fn>; blob: ReturnType<typeof vi.fn> } =>
    ({ blob: vi.fn(async () => new Uint8Array(32)), refs: vi.fn(async () => null) }) as never;

  it('before payment only the blob is requested, never refs (AC-22)', async () => {
    const s = createCheckStore();
    const src = mk();
    const enc = { ...a, preimage: undefined };
    s.loadBlob(src, 0, enc);
    s.verify(src, 0, enc);
    await Promise.resolve();
    await Promise.resolve();
    expect(src.blob).toHaveBeenCalledTimes(1);
    expect(src.refs).not.toHaveBeenCalled();
    expect(s.get(a.payment_hash!)?.blob).toBeDefined();
  });

  it('after payment requests refs; one check per payment_hash', async () => {
    vi.useFakeTimers();
    const s = createCheckStore();
    const src = mk();
    s.loadBlob(src, 0, a);
    s.verify(src, 0, a);
    s.verify(src, 0, a);
    await vi.runAllTimersAsync();
    expect(src.refs).toHaveBeenCalledWith(0, a.payment_hash);
    expect(src.blob).toHaveBeenCalledTimes(1);
    expect(s.get(a.payment_hash!)?.error).toMatch(/refs/);
    expect(s.get(a.payment_hash!)?.refs).toBeUndefined();
    vi.useRealTimers();
  });

  it('the store returns refs together with the result', async () => {
    const s = createCheckStore();
    const src = { ...mk(), refs: vi.fn(async () => fixtures.frameRefs) } as unknown as JobSource;
    s.verify(src, 0, a);
    await vi.waitFor(() => expect(s.get(a.payment_hash!)?.result ?? s.get(a.payment_hash!)?.error).toBeDefined());
    expect(s.get(a.payment_hash!)?.refs).toEqual(fixtures.frameRefs);
  });
});

describe('posterPng', () => {
  const png = (n: number) => new Uint8Array([n]);
  const pass = (n: number) => ({ verdict: 'PASS', png: png(n) }) as never;

  it('lowest-numbered frame with a browser PASS and an image; the server verdict is not trusted', () => {
    const frames = { 2: [{ ...a, payment_hash: '0x02' as const }], 0: [{ ...a, payment_hash: '0x00' as const, verdict: 'PASS' as const }], 1: [{ ...a, payment_hash: '0x01' as const }] };
    const checks: Record<string, never> = { '0x01': pass(1), '0x02': pass(2) };
    expect(posterPng(frames, (h) => checks[h])).toEqual(png(1));
  });

  it('a failed, unpaid or non-latest attempt is not a poster; no suitable frame gives undefined', () => {
    const failed = { verdict: 'TILE_FAIL', png: png(9) } as never;
    const frames = {
      0: [{ ...a, payment_hash: '0x00' as const }, { ...a, payment_hash: '0x0a' as const }],
      1: [{ ...a, payment_hash: '0x01' as const }],
      2: [{ ...a, payment_hash: '0x02' as const, preimage: undefined }],
    };
    const checks: Record<string, never> = { '0x00': pass(0), '0x01': failed, '0x02': pass(2) };
    expect(posterPng(frames, (h) => checks[h])).toBeUndefined();
    expect(posterPng({}, () => undefined)).toBeUndefined();
  });
});

describe('pngSize', () => {
  it('width and height from a real PNG header, including from a buffer slice', async () => {
    const png = await encodePng({ width: 5, height: 3, data: new Uint8ClampedArray(5 * 3 * 4) });
    expect(pngSize(png)).toEqual({ width: 5, height: 3 });
    const padded = new Uint8Array(png.length + 7);
    padded.set(png, 7);
    expect(pngSize(padded.subarray(7))).toEqual({ width: 5, height: 3 });
  });

  it('non-PNG or truncated header gives null', () => {
    expect(pngSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(pngSize(new Uint8Array(64))).toBeNull();
  });
});
