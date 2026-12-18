import { describe, expect, it } from 'vitest';
import type { NetworkChannel, NetworkNode } from '@framemesh/protocol';
import { feePercent, feeSplit, hubFeePercent, ROLE_INFO, workerRows } from './topology.ts';

const ch = (from: NetworkChannel['from'], to: NetworkChannel['to'], o: Partial<NetworkChannel> = {}): NetworkChannel =>
  ({ channel_id: `${from}-${to}`, from, to, capacity: 1000, local_balance: 700, remote_balance: 300, fee_ppm: 50_000, funding_tx: '0x' + 'a'.repeat(64), ready: true, ...o }) as NetworkChannel;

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
  it('строки воркеров: ready, ёмкость и баланс воркера из канала Hub→W; без канала — не ready', () => {
    const nodes = [{ role: 'w1', node_id: '0x01' }] as NetworkNode[];
    const rows = workerRows({ nodes, channels: [ch('artist', 'hub'), ch('hub', 'w1'), ch('hub', 'w2', { ready: false })] });
    expect(rows.map((r) => [r.id, r.ready, r.nodeId])).toEqual([['w1', true, '0x01'], ['w2', false, null], ['w3', false, null]]);
    expect(rows[0]!.balance).toBe(300);
    expect(rows[0]!.channel?.capacity).toBe(1000);
    expect(rows[2]!.channel).toBeNull();
    expect(rows[2]!.balance).toBeNull();
  });
  it('доля воркеру и комиссия Hub; без каналов Hub→W — null', () => {
    expect(feeSplit({ channels: [ch('artist', 'hub', { fee_ppm: 1000 }), ch('hub', 'w1')] })).toEqual({ worker: '95%', hub: '5%' });
    expect(feeSplit({ channels: [ch('artist', 'hub')] })).toBeNull();
  });
});
