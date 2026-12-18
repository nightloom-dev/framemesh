import { WORKER_IDS, type NetworkChannel, type NetworkInfo, type NodeRole, type Shannons, type WorkerId } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import { channelBalance } from './channel.ts';
import { maxFeePpm } from './estimate.ts';

/** Whether the node is simulated on our VPS (SPEC §11: Artist and workers). */
export const ROLE_INFO: Record<NodeRole, { simulated: boolean }> = {
  artist: { simulated: true },
  hub: { simulated: false },
  w1: { simulated: true },
  w2: { simulated: true },
  w3: { simulated: true },
};

/** fee_ppm (parts per million) → percent: 50000 → "5%", 1000 → "0.1%". */
export const feePercent = (ppm: number): string => `${Number((ppm / 10_000).toFixed(4))}%`;

/** The Hub fee applies only to Hub→Wi channels; fee_ppm of the Artist→Hub channel is the Artist node's fee, not Hub's. */
export const hubFeePercent = (c: Pick<NetworkChannel, 'from' | 'fee_ppm'>): string | null => (c.from === 'hub' ? feePercent(c.fee_ppm) : null);

export interface WorkerRow {
  id: WorkerId;
  label: string;
  nodeId: string | null;
  ready: boolean;
  /** Hub→W channel; null when the network has no channel for the worker */
  channel: NetworkChannel | null;
  /** worker's balance in the channel (its side) */
  balance: Shannons | null;
}

/** Rows W1…W3 from the network: node, Hub→Wi channel, worker balance. */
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

/** Hub fee (percent) on top of the frame price, from the largest fee_ppm over Hub→W channels; null without channels. */
export function hubFee(network: Pick<NetworkInfo, 'channels'>): string | null {
  const ppm = maxFeePpm(network);
  return ppm === null ? null : feePercent(ppm);
}
