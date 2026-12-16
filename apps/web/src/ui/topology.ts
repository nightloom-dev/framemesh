import { WORKER_IDS, type NetworkChannel, type NodeRole } from '@framemesh/protocol';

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
