import { describe, expect, it } from 'vitest';
import type { NetworkInfo } from '@framemesh/protocol';
import { artistBalance, estimate, maxFeePpm } from './estimate.ts';

describe('estimate', () => {
  it('комиссия 50000 ppm: +5%', () => expect(estimate(24, 15_000_000, 50_000)).toBe(378_000_000));
  it('нулевая комиссия: кадры × цена', () => expect(estimate(24, 15_000_000, 0)).toBe(360_000_000));
  it('округляет вверх до shannon', () => expect(estimate(1, 1, 1)).toBe(2)); // 1.000001 -> 2
});

const ch = (from: string, fee_ppm: number, local_balance = 0) => ({ from, to: 'x', fee_ppm, local_balance }) as unknown as NetworkInfo['channels'][number];
const net = (channels: NetworkInfo['channels']) => ({ nodes: [], channels, hub_peers: [], explorer_tx_url: '' }) as NetworkInfo;

describe('network helpers', () => {
  it('maxFeePpm — наибольший по hub→w, artist не считается', () => expect(maxFeePpm(net([ch('artist', 9), ch('hub', 1000), ch('hub', 5000)]))).toBe(5000));
  it('нет сети — null', () => expect(maxFeePpm(null)).toBeNull());
  it('artistBalance', () => expect(artistBalance(net([ch('hub', 1, 5), ch('artist', 0, 77)]))).toBe(77));
});
