import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import type { NetworkInfo } from '@framemesh/protocol';
import { createLiveSource, type SocketLike } from './source/live.ts';
import { createReplaySource } from './source/replay.ts';
import type { JobSource } from './source/types.ts';
import { initialJobView, jobReducer, type JobView } from './state/job.ts';
import { parseSessionQuery, replayBase, resolveRun, withJob, type Mode } from './session-logic.ts';

export interface JobSession {
  mode: Mode;
  view: JobView;
  source: JobSource | null;
  network: NetworkInfo | null;
  jobId: string | null;
  selectedK: number | null;
  error: string | null;
  startLive(jobId: string): void;
  startReplay(): void;
  select(k: number | null): void;
}

const Ctx = createContext<JobSession | null>(null);

const realFetch = (url: string) => fetch(url);
const createSocket = (path: string) =>
  new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${path}`) as unknown as SocketLike;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function JobSessionProvider({ children }: { children: ReactNode }) {
  const { mode, run, speed, jobId: initialJob } = useMemo(() => parseSessionQuery(location.search), []);
  const [view, dispatch] = useReducer(jobReducer, initialJobView);
  const [source, setSource] = useState<JobSource | null>(null);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [jobId, setJobId] = useState<string | null>(mode === 'live' ? initialJob : null);
  const [replayRun, setReplayRun] = useState(0); // растёт на каждом startReplay
  const [selectedK, select] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // network: Live — всегда при монтировании (источник без job только для /api/network)
  useEffect(() => {
    if (mode !== 'live') return;
    createLiveSource({ jobId: '', createSocket, fetch: realFetch }).network().then(setNetwork, (e) => setError(msg(e)));
  }, [mode]);

  // источник и подписка: пересоздаются при смене job / перезапуске Replay, отписка в cleanup
  useEffect(() => {
    let unsub = () => {};
    let cancelled = false;
    dispatch({ type: 'reset' });
    select(null);
    setError(null);
    const attach = (src: JobSource) => {
      setSource(src);
      unsub = src.subscribe(dispatch, (e) => setError(msg(e)));
    };
    if (mode === 'live') {
      if (jobId) attach(createLiveSource({ jobId, createSocket, fetch: realFetch }));
      else setSource(null);
    } else {
      (async () => {
        const index = run ? null : await fetch('/replay/index.json').then((r) => (r.ok ? r.json() : null), () => null);
        const name = resolveRun(run, index);
        if (!name) throw new Error('Replay: запись не выбрана (?run= или /replay/index.json)');
        if (cancelled) return;
        const src = createReplaySource({ base: replayBase(name), fetch: realFetch, speed });
        attach(src);
        src.network().then((n) => !cancelled && setNetwork(n), (e) => !cancelled && setError(msg(e)));
      })().catch((e) => !cancelled && setError(msg(e)));
    }
    return () => {
      cancelled = true;
      unsub();
    };
  }, [mode, run, speed, jobId, replayRun]);

  const startLive = useCallback((id: string) => {
    history.replaceState(null, '', location.pathname + withJob(location.search, id));
    setJobId(id);
  }, []);
  const startReplay = useCallback(() => setReplayRun((n) => n + 1), []);

  const value = useMemo<JobSession>(
    () => ({ mode, view, source, network, jobId, selectedK, error, startLive, startReplay, select }),
    [mode, view, source, network, jobId, selectedK, error, startLive, startReplay],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useJobSession(): JobSession {
  const s = useContext(Ctx);
  if (!s) throw new Error('useJobSession вне JobSessionProvider');
  return s;
}
