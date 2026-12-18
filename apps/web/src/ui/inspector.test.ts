import { describe, expect, it } from 'vitest';
import { sha256, bytesToHex, type Hex, type RgbaImage } from '@framemesh/protocol';
import { attemptNote, checksSummary, cropRgba, frameChecks, isEscape, paidResult, sha256Matches, shownAttempt } from './inspector.ts';
import type { VerifyResult } from '@framemesh/protocol';
import type { Attempt } from '../state/job.ts';

const att = (worker: string) => ({ worker, assigned_ts: 0 }) as Attempt;

describe('shownAttempt', () => {
  const list = [att('W2'), att('W1')];
  it('latest by default; a selected earlier one; out-of-range selection gives latest', () => {
    expect(shownAttempt(list, null)).toBe(1);
    expect(shownAttempt(list, 0)).toBe(0);
    expect(shownAttempt(list, 5)).toBe(1);
  });
});

describe('sha256Matches', () => {
  it('matches for a correct pair, not for a foreign hash or garbage', async () => {
    const pre = bytesToHex(new Uint8Array(32).fill(7));
    const hash = await sha256(new Uint8Array(32).fill(7));
    expect(await sha256Matches(pre, hash)).toBe(true);
    expect(await sha256Matches(pre, ('0x' + '00'.repeat(32)) as Hex)).toBe(false);
    expect(await sha256Matches('zz' as Hex, hash)).toBe(false);
  });
});

describe('cropRgba', () => {
  // 4x3 frame, pixel (x,y) = [x, y, 1, 255]
  const img: RgbaImage = { width: 4, height: 3, data: new Uint8ClampedArray(4 * 3 * 4) };
  for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) img.data.set([x, y, 1, 255], (y * 4 + x) * 4);

  it('crops a window inside the frame', () => {
    const t = cropRgba(img, 1, 1, 2);
    expect([...t]).toEqual([1, 1, 1, 255, 2, 1, 1, 255, 1, 2, 1, 255, 2, 2, 1, 255]);
  });
  it('pixels beyond the frame edge are transparent, the rest intact', () => {
    const t = cropRgba(img, 3, 2, 2);
    expect([...t]).toEqual([3, 2, 1, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect([...cropRgba(img, -1, 0, 2).slice(0, 8)]).toEqual([0, 0, 0, 0, 0, 0, 1, 255]);
  });
});

describe('paidResult', () => {
  const res = { verdict: 'PASS' } as VerifyResult;
  it('no result without preimage, a result with it', () => {
    expect(paidResult(att('w1'), res)).toBeUndefined();
    expect(paidResult({ ...att('w1'), preimage: '0x01' } as Attempt, res)).toBe(res);
    expect(paidResult(undefined, res)).toBeUndefined();
  });
});

describe('isEscape', () => {
  it('only Escape closes the panel', () => {
    expect(isEscape({ key: 'Escape' })).toBe(true);
    expect(isEscape({ key: 'Enter' })).toBe(false);
  });
});

describe('frameChecks', () => {
  const states = (v: string | undefined, sha: boolean | null, paid = true) => frameChecks(v, sha, paid).map((c) => `${c.id}:${c.state}`).join(' ');
  it('PASS: four checks passed, display order gcm, sha, ssim, tile', () => {
    expect(states('PASS', true)).toBe('gcm:pass sha:pass ssim:pass tile:pass');
    expect(checksSummary(frameChecks('PASS', true, true), true)).toEqual({ state: 'pass', text: 'All checks passed' });
  });
  it('a failure stops the chain: later checks are Skipped with a reason', () => {
    expect(states('SSIM_FAIL', true)).toBe('gcm:pass sha:pass ssim:fail tile:skip');
    expect(frameChecks('SSIM_FAIL', true, true)[3]!.note).toBe('Skipped: Whole frame, SSIM failed');
    expect(states('TILE_FAIL', true)).toBe('gcm:pass sha:pass ssim:pass tile:fail');
    expect(states('GCM_AUTH_FAIL', true)).toBe('gcm:fail sha:pass ssim:skip tile:skip');
    expect(states('HASH_MISMATCH', false)).toBe('gcm:skip sha:fail ssim:skip tile:skip');
  });
  it('direct SHA-256 computation overrides the verdict; without a verdict only it counts', () => {
    expect(states('PASS', false)).toBe('gcm:skip sha:fail ssim:skip tile:skip');
    expect(states(undefined, true)).toBe('gcm:skip sha:pass ssim:skip tile:skip');
    expect(frameChecks(undefined, null, false)[0]!.note).toBe('Skipped: frame not paid yet');
    expect(frameChecks(undefined, null, true)[0]!.note).toBe('Skipped: not checked yet');
  });
  it('one-line summary without terms, rejection reason in words; without a verdict, waiting for payment or check', () => {
    expect(checksSummary(frameChecks('GCM_AUTH_FAIL', true, true), true)).toEqual({ state: 'fail', text: '1 of 4 passed', reason: 'wrong key' });
    expect(checksSummary(frameChecks('PASS', false, true), true).reason).toBe('key does not match the payment');
    expect(checksSummary(frameChecks(undefined, true, true), true)).toEqual({ state: 'skip', text: 'Checking…' });
    expect(checksSummary(frameChecks(undefined, null, false), false).text).toBe('Not paid yet');
  });
});

describe('attemptNote', () => {
  const list = [att('w2'), att('w1')];
  it('a single attempt has no note; a failed one points to the new one, the new one to the previous', () => {
    expect(attemptNote([att('w1')], 0)).toBeNull();
    expect(attemptNote(list, 0)).toMatchObject({ target: 1, text: 'Recomputed by W1' });
    expect(attemptNote(list, 1)).toMatchObject({ target: 0, button: "Show W2's frame" });
  });
});
