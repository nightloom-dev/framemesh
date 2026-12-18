import type { Hex, NetworkChannel, NetworkInfo, Shannons } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import type { Balances } from '../state/job.ts';

/** Channel balance is always on the "to" side (Hub→Wi: Wi; Artist→Hub: You): from the network before any event, from balances after. */
export function channelBalance(c: NetworkChannel, b: Balances | null): { owner: string; shannons: Shannons } {
  if (c.from === 'artist') return { owner: 'You', shannons: b?.artist ?? c.local_balance };
  const w = c.to as keyof Balances['workers'];
  return { owner: workerLabel(c.to), shannons: b?.workers[w] ?? c.remote_balance };
}

/** The Artist→Hub channel and Artist's balance in it (before job events); both null when there is no network or channel. */
export function artistChannel(network: Pick<NetworkInfo, 'channels'> | null): { channel: NetworkChannel | null; balance: Shannons | null } {
  const channel = network?.channels.find((c) => c.from === 'artist' && c.to === 'hub') ?? null;
  return { channel, balance: channel && channelBalance(channel, null).shannons };
}

/** Header badge (SPEC §9.1): "Recording" for a recording; Live shows "Live" until the network loads, "Offline" when the coordinator is down, then "Pudge testnet" or "Simulated network" (local stand); no status dot (SPEC §10). */
export function networkBadge(mode: 'live' | 'replay', network: Pick<NetworkInfo, 'simulated'> | null, down = false): { text: string; simulated: boolean; muted: boolean } {
  if (mode === 'replay') return { text: 'Recording', simulated: false, muted: false };
  if (down && !network) return { text: 'Offline', simulated: false, muted: true }; // not "green", but not a fake network either
  if (!network) return { text: 'Live', simulated: false, muted: false };
  return network.simulated ? { text: 'Simulated network', simulated: true, muted: true } : { text: 'Pudge testnet', simulated: false, muted: false };
}

export interface ChannelPopover {
  yours: Shannons;
  hub: Shannons;
  capacity: Shannons;
  /** Artist's share of the channel, 0…100 (bar) */
  share: number;
  nodeId: Hex | null;
  fundingTx: Hex;
}

/** Data for the Channel chip popover: Artist→Hub channel sides, capacity, Artist node id and funding tx; null when there is no network or channel. */
export function channelPopover(network: NetworkInfo | null): ChannelPopover | null {
  const { channel, balance } = artistChannel(network);
  if (!network || !channel || balance === null) return null;
  const total = balance + channel.remote_balance;
  return {
    yours: balance,
    hub: channel.remote_balance,
    capacity: channel.capacity,
    share: total > 0 ? (balance / total) * 100 : 0,
    nodeId: network.nodes.find((n) => n.role === 'artist')?.node_id ?? null,
    fundingTx: channel.funding_tx,
  };
}
