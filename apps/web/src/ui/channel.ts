import type { Hex, NetworkChannel, NetworkInfo, Shannons } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import type { Balances } from '../state/job.ts';
import { maxFeePpm } from './estimate.ts';

/** Баланс канала всегда со стороны «to»-конца (Hub→Wi: Wi; Artist→Hub: Artist): до события — из сети, после — из balances. */
export function channelBalance(c: NetworkChannel, b: Balances | null): { owner: string; shannons: Shannons } {
  if (c.from === 'artist') return { owner: 'Artist', shannons: b?.artist ?? c.local_balance };
  const w = c.to as keyof Balances['workers'];
  return { owner: workerLabel(c.to), shannons: b?.workers[w] ?? c.remote_balance };
}

/** Канал Artist→Hub и баланс Artist в нём (до событий джоба); сети или канала нет — оба null. */
export function artistChannel(network: Pick<NetworkInfo, 'channels'> | null): { channel: NetworkChannel | null; balance: Shannons | null } {
  const channel = network?.channels.find((c) => c.from === 'artist' && c.to === 'hub') ?? null;
  return { channel, balance: channel && channelBalance(channel, null).shannons };
}

/** Бейдж шапки (SPEC §9.1): запись — «Recording»; Live — «● Live» до загрузки сети, «● Live · offline» — coordinator недоступен, «● Live Pudge Testnet» или «● Live · Simulated network» (локальный стенд). */
export function networkBadge(mode: 'live' | 'replay', network: Pick<NetworkInfo, 'simulated'> | null, down = false): { text: string; simulated: boolean; muted: boolean } {
  if (mode === 'replay') return { text: 'Recording', simulated: false, muted: false };
  if (down && !network) return { text: '● Live · offline', simulated: false, muted: true }; // не «зелёный», но и не подмена сети
  if (!network) return { text: '● Live', simulated: false, muted: false };
  return network.simulated ? { text: '● Live · Simulated network', simulated: true, muted: true } : { text: '● Live Pudge Testnet', simulated: false, muted: false };
}

export interface ChannelPopover {
  yours: Shannons;
  hub: Shannons;
  capacity: Shannons;
  /** доля стороны Artist в канале, 0…100 (полоса) */
  share: number;
  /** комиссия Hub из fee_ppm каналов hub→worker, «5%»; нет таких каналов — null */
  feePct: string | null;
  nodeId: Hex | null;
  fundingTx: Hex;
}

/** Данные поповера чипа Channel: стороны канала Artist→Hub, ёмкость, комиссия, node id Artist и funding tx; сети или канала нет — null. */
export function channelPopover(network: NetworkInfo | null): ChannelPopover | null {
  const { channel, balance } = artistChannel(network);
  if (!network || !channel || balance === null) return null;
  const total = balance + channel.remote_balance;
  const ppm = maxFeePpm(network);
  return {
    yours: balance,
    hub: channel.remote_balance,
    capacity: channel.capacity,
    share: total > 0 ? (balance / total) * 100 : 0,
    feePct: ppm === null ? null : `${+(ppm / 10_000).toFixed(2)}%`,
    nodeId: network.nodes.find((n) => n.role === 'artist')?.node_id ?? null,
    fundingTx: channel.funding_tx,
  };
}
