// App-level stand network: GET /api/network with retry (ADR-0021). Replay does not request it (AC-26).
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { NetworkInfo } from '@framemesh/protocol';
import { getJson } from './api.ts';
import { networkRetryMs } from './session-logic.ts';
import { INFO_TIMEOUT_MS, withTimeout } from './source/types.ts';

export interface NetworkState {
  network: NetworkInfo | null;
  /** /api/network is unavailable (retried with a growing interval of 5…30 s until it answers) */
  down: boolean;
}

const Ctx = createContext<NetworkState>({ network: null, down: false });

/** The response looks like NetworkInfo: a site copy without a backend returns html/empty with 200, which is a failure, not a network. */
export const isNetworkInfo = (x: unknown): x is NetworkInfo =>
  typeof x === 'object' && x !== null && Array.isArray((x as NetworkInfo).nodes) && Array.isArray((x as NetworkInfo).channels);

/** Requests the network until it answers; a failure (including a malformed response) sets `down` and retries after `networkRetryMs`. Returns a stop function. */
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
