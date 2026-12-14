import type { NetworkChannel, NetworkInfo, Shannons } from '@framemesh/protocol';
import { workerLabel } from '../format.ts';
import type { Balances } from '../state/job.ts';

/** Баланс канала всегда со стороны «to»-конца (Hub→Wi: Wi; Artist→Hub: Artist): до события — из сети, после — из balances. */
export function channelBalance(c: NetworkChannel, b: Balances | null): { owner: string; shannons: Shannons } {
  if (c.from === 'artist') return { owner: 'Artist', shannons: b?.artist ?? c.local_balance };
  const w = c.to as keyof Balances['workers'];
  return { owner: workerLabel(c.to), shannons: b?.workers[w] ?? c.remote_balance };
}

/** Бейдж шапки (SPEC §9.1): Replay; Live — «● Live» до загрузки сети, «● Live · offline» — coordinator недоступен, «● Live Pudge Testnet» или «● Live · Simulated network» (локальный стенд). */
export function networkBadge(mode: 'live' | 'replay', network: Pick<NetworkInfo, 'simulated'> | null, down = false): { text: string; simulated: boolean; muted: boolean } {
  if (mode === 'replay') return { text: 'Replay', simulated: false, muted: false };
  if (down && !network) return { text: '● Live · offline', simulated: false, muted: true }; // не «зелёный», но и не подмена сети
  if (!network) return { text: '● Live', simulated: false, muted: false };
  return network.simulated ? { text: '● Live · Simulated network', simulated: true, muted: true } : { text: '● Live Pudge Testnet', simulated: false, muted: false };
}
