// Сеть стенда на уровне приложения: GET /api/network с повтором (ADR-0021). Replay её не запрашивает (AC-26).
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { NetworkInfo } from '@framemesh/protocol';
import { getJson } from './api.ts';
import { networkRetryMs } from './session-logic.ts';
import { INFO_TIMEOUT_MS, withTimeout } from './source/types.ts';

export interface NetworkState {
  network: NetworkInfo | null;
  /** /api/network недоступен (повтор с ростом интервала 5…30 с, пока не ответит) */
  down: boolean;
}

const Ctx = createContext<NetworkState>({ network: null, down: false });

/** Ответ похож на NetworkInfo: копия сайта без backend отдаёт html/пусто с кодом 200 — это сбой, а не сеть. */
export const isNetworkInfo = (x: unknown): x is NetworkInfo =>
  typeof x === 'object' && x !== null && Array.isArray((x as NetworkInfo).nodes) && Array.isArray((x as NetworkInfo).channels);

/** Запрашивает сеть, пока не ответит; сбой (в том числе ответ не той формы) — `down` и повтор `networkRetryMs`. Возвращает остановку. */
export function pollNetwork(get: (signal: AbortSignal) => Promise<unknown>, set: (update: (s: NetworkState) => NetworkState) => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  let attempt = 0;
  const ac = new AbortController();
  const fail = () => {
    if (stopped) return;
    set((s) => ({ ...s, down: true }));
    timer = setTimeout(load, networkRetryMs(attempt++));
  };
  const load = () =>
    withTimeout(INFO_TIMEOUT_MS, get, ac.signal).then((r) => {
      if (stopped) return;
      if (isNetworkInfo(r)) set(() => ({ network: r, down: false }));
      else fail();
    }, fail);
  void load();
  return () => {
    stopped = true;
    clearTimeout(timer);
    ac.abort();
  };
}

export function NetworkProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [state, setState] = useState<NetworkState>({ network: null, down: false });
  useEffect(() => (enabled ? pollNetwork((signal) => getJson<NetworkInfo>('/api/network', signal), setState) : undefined), [enabled]);
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

export const useNetwork = (): NetworkState => useContext(Ctx);
