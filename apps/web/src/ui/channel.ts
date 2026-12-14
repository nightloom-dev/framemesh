import type { NetworkChannel, NetworkInfo, Shannons } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import type { Balances } from '../state/job.ts';

/** Баланс канала всегда со стороны «to»-конца (Hub→Wi: Wi; Artist→Hub: Artist): до события — из сети, после — из balances. */
export function channelBalance(c: NetworkChannel, b: Balances | null): { owner: string; shannons: Shannons } {
  if (c.from === 'artist') return { owner: 'Artist', shannons: b?.artist ?? c.local_balance };
  const w = c.to as keyof Balances['workers'];
  return { owner: workerLabel(c.to), shannons: b?.workers[w] ?? c.remote_balance };
}

/** Значок сети в Live: подменённая сеть (локальный стенд) не называется Pudge Testnet; в Replay значка нет. */
export function networkBadge(mode: 'live' | 'replay', network: Pick<NetworkInfo, 'simulated'> | null): { text: string; simulated: boolean } | null {
  if (mode !== 'live' || !network) return null;
  return network.simulated ? { text: 'Simulated network', simulated: true } : { text: '● Live Pudge Testnet', simulated: false };
}
