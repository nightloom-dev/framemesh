import { describe, expect, it } from 'vitest';
import { feePercent, hubFeePercent, ROLE_INFO } from './topology.ts';

describe('topology', () => {
  it('fee_ppm → проценты', () => {
    expect(feePercent(50_000)).toBe('5%');
    expect(feePercent(1000)).toBe('0.1%');
    expect(feePercent(0)).toBe('0%');
  });
  it('комиссия Hub только у каналов from=hub (pudge-1: artist→hub 1000)', () => {
    expect(hubFeePercent({ from: 'artist', fee_ppm: 1000 })).toBeNull();
    expect(hubFeePercent({ from: 'hub', fee_ppm: 50_000 })).toBe('5%');
  });
  it('симулированы Artist и воркеры, Hub нет (SPEC §11)', () => {
    expect(Object.entries(ROLE_INFO).filter(([, v]) => v.simulated).map(([k]) => k)).toEqual(['artist', 'w1', 'w2', 'w3']);
  });
});
