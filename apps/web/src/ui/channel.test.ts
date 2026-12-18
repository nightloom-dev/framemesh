import { describe, expect, it } from 'vitest';
import type { NetworkChannel } from '@framemesh/protocol';
import { artistChannel, channelBalance, channelPopover, networkBadge } from './channel.ts';

const ch = (from: 'artist' | 'hub', to: 'hub' | 'w1'): NetworkChannel => ({
  channel_id: '0x01', from, to, funding_tx: '0x02', capacity: 100, local_balance: 100, remote_balance: 0, fee_ppm: 0, ready: true,
});
const bal = { artist: 70, hub: 5, workers: { w1: 15, w2: 0, w3: 0 } };

describe('channelBalance', () => {
  it('before event: artist local, worker remote', () => {
    expect(channelBalance(ch('artist', 'hub'), null)).toEqual({ owner: 'Artist', shannons: 100 });
    expect(channelBalance(ch('hub', 'w1'), null)).toEqual({ owner: 'W1', shannons: 0 });
  });
  it('after event: same sides', () => {
    expect(channelBalance(ch('artist', 'hub'), bal)).toEqual({ owner: 'Artist', shannons: 70 });
    expect(channelBalance(ch('hub', 'w1'), bal)).toEqual({ owner: 'W1', shannons: 15 });
  });
});

describe('networkBadge', () => {
  it('simulated true / false / нет поля; сеть не загружена — «● Live»; запись — «Recording»', () => {
    expect(networkBadge('live', { simulated: true })).toEqual({ text: '● Live · Simulated network', simulated: true, muted: true });
    expect(networkBadge('live', { simulated: false })).toEqual({ text: '● Live Pudge Testnet', simulated: false, muted: false });
    expect(networkBadge('live', {})).toEqual({ text: '● Live Pudge Testnet', simulated: false, muted: false });
    expect(networkBadge('live', null)).toEqual({ text: '● Live', simulated: false, muted: false });
    expect(networkBadge('live', null, true)).toEqual({ text: '● Live · offline', simulated: false, muted: true });
    expect(networkBadge('live', { simulated: false }, true)).toEqual({ text: '● Live Pudge Testnet', simulated: false, muted: false });
    expect(networkBadge('replay', null, true)).toEqual({ text: 'Recording', simulated: false, muted: false });
    expect(networkBadge('replay', { simulated: true })).toEqual({ text: 'Recording', simulated: false, muted: false });
  });
});

describe('artistChannel', () => {
  it('канал artist→hub и баланс Artist; нет сети или канала — null', () => {
    const net = { channels: [ch('hub', 'w1'), { ...ch('artist', 'hub'), local_balance: 77 }] };
    expect(artistChannel(net)).toEqual({ channel: net.channels[1], balance: 77 });
    expect(artistChannel({ channels: [ch('hub', 'w1')] })).toEqual({ channel: null, balance: null });
    expect(artistChannel(null)).toEqual({ channel: null, balance: null });
  });
});

describe('channelPopover', () => {
  const net = {
    nodes: [{ role: 'artist' as const, node_id: '0xaa' as const }],
    channels: [{ ...ch('artist', 'hub'), capacity: 100, local_balance: 75, remote_balance: 25, funding_tx: '0xf1' as const }, { ...ch('hub', 'w1'), fee_ppm: 50_000 }],
    hub_peers: [],
    explorer_tx_url: 'https://x/{tx}',
  };
  it('стороны, ёмкость, комиссия, node id и funding tx', () => {
    expect(channelPopover(net)).toEqual({ yours: 75, hub: 25, capacity: 100, share: 75, feePct: '5%', nodeId: '0xaa', fundingTx: '0xf1' });
  });
  it('нет комиссии или node id — null; нет сети или канала — null', () => {
    const bare = { ...net, nodes: [], channels: [net.channels[0]!] };
    expect(channelPopover(bare)).toMatchObject({ feePct: null, nodeId: null });
    expect(channelPopover({ ...net, channels: [] })).toBeNull();
    expect(channelPopover(null)).toBeNull();
  });
});
