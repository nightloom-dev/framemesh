import { WORKER_IDS, type NetworkInfo, type NodeRole, type Shannons } from '@framemesh/protocol';
import { channelBalance } from './channel.ts';
import type { Balances } from '../state/job.ts';

export const STRIP_ROLES: NodeRole[] = ['artist', 'hub', ...WORKER_IDS];

/** Баланс ноды для полосы: из джоба, до первого события — из сети; нет ни того ни другого — null. Hub — сумма его сторон всех каналов (как `balances.hub`). */
export function stripBalance(role: NodeRole, network: NetworkInfo | null, b: Balances | null): Shannons | null {
  if (role === 'hub') {
    if (b) return b.hub;
    const sides = network?.channels.flatMap((c) => (c.from === 'hub' ? [c.local_balance] : c.to === 'hub' ? [c.remote_balance] : []));
    return sides?.length ? sides.reduce((x, y) => x + y, 0) : null;
  }
  if (role === 'artist') {
    const c = network?.channels.find((x) => x.from === 'artist');
    return b?.artist ?? c?.local_balance ?? null;
  }
  const c = network?.channels.find((x) => x.to === role);
  return b?.workers[role] ?? (c ? channelBalance(c, b).shannons : null);
}
