import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import type { AnchorInfo, JobInfo, NetworkInfo, ReplayManifest, Shannons } from '@framemesh/protocol';
import { getJson } from './api.ts';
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
  /** имя записи Replay; null в Live и пока не выбрана */
  run: string | null;
  /** кадров в джобе: Replay — manifest.frames, Live — JobInfo.frames; null — не известно */
  totalFrames: number | null;
  /** цена кадра (Replay — manifest.price, Live — JobInfo.price); null — не известна */
  price: Shannons | null;
  /** anchor из JobInfo (Live), восстановление после перезагрузки; null — нет или JobInfo недоступен */
  anchor: AnchorInfo | null;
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
  const { mode, run: queryRun, speed, jobId: initialJob } = useMemo(() => parseSessionQuery(location.search), []);
  const [view, dispatch] = useReducer(jobReducer, initialJobView);
  const [source, setSource] = useState<JobSource | null>(null);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [jobId, setJobId] = useState<string | null>(mode === 'live' ? initialJob : null);
  const [replayRun, setReplayRun] = useState(0); // растёт на каждом startReplay
  const [run, setRun] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ totalFrames: number; price: Shannons; anchor: AnchorInfo | null } | null>(null);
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
    setMeta(null);
    setRun(null);
    const attach = (src: JobSource) => {
      setSource(src);
      unsub = src.subscribe(dispatch, (e) => setError(msg(e)));
    };
    if (mode === 'live') {
      if (jobId) {
        attach(createLiveSource({ jobId, createSocket, fetch: realFetch }));
        // нет JobInfo (старый coordinator, сбой) — число кадров вычислится по событиям
        getJson<JobInfo>(`/api/jobs/${encodeURIComponent(jobId)}`).then(
          (i) => !cancelled && i && setMeta({ totalFrames: i.frames, price: i.price, anchor: i.anchor ?? null }),
          () => {},
        );
      }
      else setSource(null);
    } else {
      (async () => {
        const index = queryRun ? null : await getJson<{ default?: unknown }>('/replay/index.json').catch(() => null);
        const name = resolveRun(queryRun, index);
        if (!name) throw new Error('Replay: запись не выбрана (?run= или /replay/index.json)');
        if (cancelled) return;
        setRun(name);
        const src = createReplaySource({ base: replayBase(name), fetch: realFetch, speed });
        attach(src);
        // один manifest.json на старт: из него и счётчики, и сеть
        getJson<ReplayManifest>(`${replayBase(name)}/manifest.json`).then(
          (m) => {
            if (cancelled) return;
            if (!m) throw new Error(`Replay recording not found: ${replayBase(name)}`);
            setMeta({ totalFrames: m.frames, price: m.price, anchor: null });
            setNetwork(m.network);
          },
          (e) => !cancelled && setError(msg(e)),
        );
      })().catch((e) => !cancelled && setError(msg(e)));
    }
    return () => {
      cancelled = true;
      unsub();
    };
  }, [mode, queryRun, speed, jobId, replayRun]);

  const startLive = useCallback((id: string) => {
    history.replaceState(null, '', location.pathname + withJob(location.search, id));
    setJobId(id);
  }, []);
  const startReplay = useCallback(() => setReplayRun((n) => n + 1), []);

  const value = useMemo<JobSession>(
    () => ({ mode, view, source, network, jobId, run, totalFrames: meta?.totalFrames ?? null, price: meta?.price ?? null, anchor: meta?.anchor ?? null, selectedK, error, startLive, startReplay, select }),
    [mode, view, source, network, jobId, run, meta, selectedK, error, startLive, startReplay],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useJobSession(): JobSession {
  const s = useContext(Ctx);
  if (!s) throw new Error('useJobSession вне JobSessionProvider');
  return s;
}
