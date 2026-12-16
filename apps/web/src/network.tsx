// Сеть стенда на уровне приложения: GET /api/network с повтором (ADR-0021). Replay её не запрашивает (AC-26).
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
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

export function NetworkProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [state, setState] = useState<NetworkState>({ network: null, down: false });
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let attempt = 0;
    const load = () =>
      withTimeout(INFO_TIMEOUT_MS, (signal) => getJson<NetworkInfo>('/api/network', signal)).then(
        (network) => !stopped && setState({ network, down: false }),
        () => !stopped && (setState((s) => ({ ...s, down: true })), (timer = setTimeout(load, networkRetryMs(attempt++)))),
      );
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [enabled]);
  const value = useMemo(() => state, [state]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useNetwork = (): NetworkState => useContext(Ctx);
