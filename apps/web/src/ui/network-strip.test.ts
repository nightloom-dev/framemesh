import { describe, expect, it } from 'vitest';
import type { NetworkInfo } from '@framemesh/protocol';
import { stripBalance } from './network-strip.ts';

const ch = (from: string, to: string, local: number, remote: number) => ({ channel_id: `${from}${to}`, from, to, funding_tx: '0x', local_balance: local, remote_balance: remote });
const net = { nodes: [], channels: [ch('artist', 'hub', 100, 40), ch('hub', 'w1', 7, 3), ch('hub', 'w2', 7, 4)], hub_peers: [] } as unknown as NetworkInfo;
const b = { artist: 90, hub: 50, workers: { w1: 11, w2: 12, w3: 13 } };

describe('stripBalance', () => {
  it('before the first event: from the network', () => {
    expect(stripBalance('artist', net, null)).toBe(100);
    expect(stripBalance('hub', net, null)).toBe(54); // 40 + 7 + 7: его стороны всех каналов
    expect(stripBalance('w1', net, null)).toBe(3);
    expect(stripBalance('w3', net, null)).toBeNull();
  });
  it('after events: from the job', () => {
    expect(stripBalance('artist', net, b)).toBe(90);
    expect(stripBalance('hub', net, b)).toBe(50);
    expect(stripBalance('w2', net, b)).toBe(12);
  });
  it('nothing known', () => expect(stripBalance('hub', null, null)).toBeNull());
});
