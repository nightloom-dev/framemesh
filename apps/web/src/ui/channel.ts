import type { Hex, NetworkChannel, NetworkInfo, Shannons } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import type { Balances } from '../state/job.ts';

/** Баланс канала всегда со стороны «to»-конца (Hub→Wi: Wi; Artist→Hub: You): до события — из сети, после — из balances. */
export function channelBalance(c: NetworkChannel, b: Balances | null): { owner: string; shannons: Shannons } {
  if (c.from === 'artist') return { owner: 'You', shannons: b?.artist ?? c.local_balance };
  const w = c.to as keyof Balances['workers'];
  return { owner: workerLabel(c.to), shannons: b?.workers[w] ?? c.remote_balance };
}

/** Канал Artist→Hub и баланс Artist в нём (до событий джоба); сети или канала нет — оба null. */
export function artistChannel(network: Pick<NetworkInfo, 'channels'> | null): { channel: NetworkChannel | null; balance: Shannons | null } {
  const channel = network?.channels.find((c) => c.from === 'artist' && c.to === 'hub') ?? null;
  return { channel, balance: channel && channelBalance(channel, null).shannons };
}

/** Бейдж шапки (SPEC §9.1): запись — «Recording»; Live — «Live» до загрузки сети, «Offline» — coordinator недоступен, «Pudge testnet» или «Simulated network»; без точки статуса (SPEC §10) (локальный стенд). */
export function networkBadge(mode: 'live' | 'replay', network: Pick<NetworkInfo, 'simulated'> | null, down = false): { text: string; simulated: boolean; muted: boolean } {
  if (mode === 'replay') return { text: 'Recording', simulated: false, muted: false };
  if (down && !network) return { text: 'Offline', simulated: false, muted: true }; // не «зелёный», но и не подмена сети
  if (!network) return { text: 'Live', simulated: false, muted: false };
  return network.simulated ? { text: 'Simulated network', simulated: true, muted: true } : { text: 'Pudge testnet', simulated: false, muted: false };
}

export interface ChannelPopover {
  yours: Shannons;
  hub: Shannons;
  capacity: Shannons;
  /** доля стороны Artist в канале, 0…100 (полоса) */
  share: number;
  nodeId: Hex | null;
  fundingTx: Hex;
}

/** Данные поповера чипа Channel: стороны канала Artist→Hub, ёмкость, node id Artist и funding tx; сети или канала нет — null. */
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
