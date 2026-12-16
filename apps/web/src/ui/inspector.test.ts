import { describe, expect, it } from 'vitest';
import { sha256, bytesToHex, type Hex, type RgbaImage } from '@framemesh/protocol';
import { cropRgba, isEscape, paidResult, sha256Matches, shownAttempt } from './inspector.ts';
import type { VerifyResult } from '@framemesh/protocol';
import type { Attempt } from '../state/job.ts';

const att = (worker: string) => ({ worker, assigned_ts: 0 }) as Attempt;

describe('shownAttempt', () => {
  const list = [att('W2'), att('W1')];
  it('по умолчанию последняя; выбранная прошлая; выбор вне диапазона — последняя', () => {
    expect(shownAttempt(list, null)).toBe(1);
    expect(shownAttempt(list, 0)).toBe(0);
    expect(shownAttempt(list, 5)).toBe(1);
  });
});

describe('sha256Matches', () => {
  it('совпадает для верной пары, нет — для чужого хэша и мусора', async () => {
    const pre = bytesToHex(new Uint8Array(32).fill(7));
    const hash = await sha256(new Uint8Array(32).fill(7));
    expect(await sha256Matches(pre, hash)).toBe(true);
    expect(await sha256Matches(pre, ('0x' + '00'.repeat(32)) as Hex)).toBe(false);
    expect(await sha256Matches('zz' as Hex, hash)).toBe(false);
  });
});

describe('cropRgba', () => {
  // 4x3 кадр, пиксель (x,y) = [x, y, 1, 255]
  const img: RgbaImage = { width: 4, height: 3, data: new Uint8ClampedArray(4 * 3 * 4) };
  for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) img.data.set([x, y, 1, 255], (y * 4 + x) * 4);

  it('вырезает окно внутри кадра', () => {
    const t = cropRgba(img, 1, 1, 2);
    expect([...t]).toEqual([1, 1, 1, 255, 2, 1, 1, 255, 1, 2, 1, 255, 2, 2, 1, 255]);
  });
  it('за краем кадра — прозрачные пиксели, остальное на месте', () => {
    const t = cropRgba(img, 3, 2, 2);
    expect([...t]).toEqual([3, 2, 1, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect([...cropRgba(img, -1, 0, 2).slice(0, 8)]).toEqual([0, 0, 0, 0, 0, 0, 1, 255]);
  });
});

describe('paidResult', () => {
  const res = { verdict: 'PASS' } as VerifyResult;
  it('без preimage результата нет, с preimage — есть', () => {
    expect(paidResult(att('w1'), res)).toBeUndefined();
    expect(paidResult({ ...att('w1'), preimage: '0x01' } as Attempt, res)).toBe(res);
    expect(paidResult(undefined, res)).toBeUndefined();
  });
});

describe('isEscape', () => {
  it('только Escape закрывает панель', () => {
    expect(isEscape({ key: 'Escape' })).toBe(true);
    expect(isEscape({ key: 'Enter' })).toBe(false);
  });
});
