import { WORKER_IDS, type NetworkChannel, type NetworkInfo, type NodeRole, type Shannons, type WorkerId } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import { channelBalance } from './channel.ts';
import { maxFeePpm } from './estimate.ts';

/** Роли нод в порядке показа (полоса баланса и Topology). */
export const ROLES: NodeRole[] = ['artist', 'hub', ...WORKER_IDS];

/** Что делает нода (SPEC §3.3) и симулирована ли она на нашем VPS (SPEC §11: Artist и воркеры). */
export const ROLE_INFO: Record<NodeRole, { does: string; simulated: boolean }> = {
  artist: { does: 'Pays for frames', simulated: true },
  hub: { does: 'Forwards the payment and takes the fee', simulated: false },
  w1: { does: 'Renders and issues invoices', simulated: true },
  w2: { does: 'Renders and issues invoices', simulated: true },
  w3: { does: 'Renders and issues invoices', simulated: true },
};

/** fee_ppm (миллионные доли) → проценты: 50000 → "5%", 1000 → "0.1%". */
export const feePercent = (ppm: number): string => `${Number((ppm / 10_000).toFixed(4))}%`;

/** Комиссия Hub — только у каналов Hub→Wi; fee_ppm канала Artist→Hub — комиссия ноды Artist, не Hub. */
export const hubFeePercent = (c: Pick<NetworkChannel, 'from' | 'fee_ppm'>): string | null => (c.from === 'hub' ? feePercent(c.fee_ppm) : null);

export interface WorkerRow {
  id: WorkerId;
  label: string;
  nodeId: string | null;
  ready: boolean;
  /** канал Hub→W; воркера без канала нет в сети */
  channel: NetworkChannel | null;
  /** баланс воркера в канале (его сторона) */
  balance: Shannons | null;
}

/** Строки W1…W3 по сети: нода, канал Hub→Wi, баланс воркера. */
export function workerRows(network: Pick<NetworkInfo, 'nodes' | 'channels'>): WorkerRow[] {
  return WORKER_IDS.map((id) => {
    const channel = network.channels.find((c) => c.from === 'hub' && c.to === id) ?? null;
    return {
      id,
      label: workerLabel(id),
      nodeId: network.nodes.find((n) => n.role === id)?.node_id ?? null,
      ready: channel?.ready ?? false,
      channel,
      balance: channel && channelBalance(channel, null).shannons,
    };
  });
}

/** Доля воркеру и комиссия Hub (проценты) по наибольшему fee_ppm каналов Hub→W; нет каналов — null. */
export function feeSplit(network: Pick<NetworkInfo, 'channels'>): { worker: string; hub: string } | null {
  const ppm = maxFeePpm(network as NetworkInfo);
  return ppm === null ? null : { worker: feePercent(1_000_000 - ppm), hub: feePercent(ppm) };
}
