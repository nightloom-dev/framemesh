import { describe, expect, it } from 'vitest';
import type { NetworkInfo } from '@framemesh/protocol';
import { estimate, maxFeePpm } from './estimate.ts';

describe('estimate', () => {
  it('fee 50000 ppm: +5%', () => expect(estimate(24, 15_000_000, 50_000)).toBe(378_000_000));
  it('zero fee: frames × price', () => expect(estimate(24, 15_000_000, 0)).toBe(360_000_000));
  it('rounds up to a whole shannon', () => expect(estimate(1, 1, 1)).toBe(2)); // 1.000001 -> 2
});

const ch = (from: string, fee_ppm: number, local_balance = 0) => ({ from, to: 'x', fee_ppm, local_balance }) as unknown as NetworkInfo['channels'][number];
const net = (channels: NetworkInfo['channels']) => ({ nodes: [], channels, hub_peers: [], explorer_tx_url: '' }) as NetworkInfo;

describe('network helpers', () => {
  it('maxFeePpm is the largest over hub→w, artist is ignored', () => expect(maxFeePpm(net([ch('artist', 9), ch('hub', 1000), ch('hub', 5000)]))).toBe(5000));
  it('no network gives null', () => expect(maxFeePpm(null)).toBeNull());
});
