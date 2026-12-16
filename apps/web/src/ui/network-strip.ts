import type { NetworkInfo, NodeRole, Shannons } from '@framemesh/protocol';
import { artistChannel, channelBalance } from './channel.ts';
import type { Balances } from '../state/job.ts';

/** Баланс ноды для полосы: из джоба, до первого события — из сети; нет ни того ни другого — null. Hub — сумма его сторон всех каналов (как `balances.hub`). */
export function stripBalance(role: NodeRole, network: NetworkInfo | null, b: Balances | null): Shannons | null {
  if (role === 'hub') {
    if (b) return b.hub;
    const sides = network?.channels.flatMap((c) => (c.from === 'hub' ? [c.local_balance] : c.to === 'hub' ? [c.remote_balance] : []));
    return sides?.length ? sides.reduce((x, y) => x + y, 0) : null;
  }
  if (role === 'artist') {
    return b?.artist ?? artistChannel(network).balance;
  }
  const c = network?.channels.find((x) => x.to === role);
  return b?.workers[role] ?? (c ? channelBalance(c, b).shannons : null);
}
