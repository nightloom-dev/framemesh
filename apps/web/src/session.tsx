import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import type { AnchorInfo, JobInfo, NetworkInfo, Shannons } from '@framemesh/protocol';
import { getJson } from './api.ts';
import { createLiveSource, watchLive, type SocketLike } from './source/live.ts';
import { createReplaySource, fetchReplayIndex, indexOf } from './source/replay.ts';
import type { JobSource } from './source/types.ts';
import { initialJobView, jobReducer, type JobView } from './state/job.ts';
import { badIdMessage, jobNotFoundMessage, metaFor, networkRetryMs, parseSessionQuery, replayBase, resolveRun, withJob, type Mode } from './session-logic.ts';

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
  /** Replay: файлы результата записи (`mp4`, `zip`) из /replay/index.json; пусто — нет или не известно */
  outputs: readonly string[];
  selectedK: number | null;
  error: string | null;
  /** Live: /api/network недоступен (повтор с ростом интервала 5…30 с, пока не ответит) */
  networkDown: boolean;
  /** Live: coordinator не знает джоб из ?job= (404) */
  jobNotFound: boolean;
  startLive(jobId: string): void;
  /** убрать ?job= из адреса: стартовый экран без джоба */
  resetJob(): void;
  startReplay(): void;
  select(k: number | null): void;
}

const Ctx = createContext<JobSession | null>(null);

const realFetch = (url: string) => fetch(url);
const createSocket = (path: string) =>
  new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${path}`) as unknown as SocketLike;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function JobSessionProvider({ children }: { children: ReactNode }) {
  const { mode, run: queryRun, speed, jobId: initialJob, badJob } = useMemo(() => parseSessionQuery(location.search), []);
  const [view, dispatch] = useReducer(jobReducer, initialJobView);
  const [source, setSource] = useState<JobSource | null>(null);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [jobId, setJobId] = useState<string | null>(mode === 'live' ? initialJob : null);
  const [replayRun, setReplayRun] = useState(0); // растёт на каждом startReplay
  const [run, setRun] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ jobId: string | null; totalFrames: number; price: Shannons; anchor: AnchorInfo | null; outputs: string[] } | null>(null);
  const [selectedK, select] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [networkDown, setNetworkDown] = useState(false);
  const [jobNotFound, setJobNotFound] = useState(false);

  // network: Live — всегда при монтировании (источник без job только для /api/network)
  useEffect(() => {
    if (mode !== 'live') return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let attempt = 0;
    // молчащий coordinator не должен вешать страницу: по таймауту — тот же путь networkDown
    const timed = (url: string) => fetch(url, { signal: AbortSignal.timeout(8000) });
    const load = () =>
      createLiveSource({ jobId: '', createSocket, fetch: timed }).network().then(
        (n) => !stopped && (setNetwork(n), setNetworkDown(false)),
        () => !stopped && (setNetworkDown(true), (timer = setTimeout(load, networkRetryMs(attempt++)))),
      );
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [mode]);

  // источник и подписка: пересоздаются при смене job / перезапуске Replay, отписка в cleanup
  useEffect(() => {
    let unsub = () => {};
    let cancelled = false;
    dispatch({ type: 'reset' });
    select(null);
    setError(null);
    setJobNotFound(false);
    setMeta(null);
    setRun(null);
    const attach = (src: JobSource) => {
      setSource(src);
      unsub = src.subscribe(dispatch, (e) => setError(msg(e)));
    };
    if (mode === 'live') {
      if (jobId) {
        const src = createLiveSource({ jobId, createSocket, fetch: realFetch });
        setSource(src);
        unsub = watchLive(src, () => getJson<JobInfo>(`/api/jobs/${encodeURIComponent(jobId)}`), {
          onEvent: dispatch,
          onError: (e) => setError(msg(e)),
          onInfo: (i) => setMeta({ jobId, totalFrames: i.frames, price: i.price, anchor: i.anchor ?? null, outputs: [] }),
          onNotFound: () => (setError(jobNotFoundMessage), setJobNotFound(true)),
        });
      }
      else {
        setSource(null);
        if (badJob) setError(badIdMessage('job id', badJob));
      }
    } else {
      (async () => {
        const index = fetchReplayIndex(realFetch); // один запрос на загрузку: из него и default, и outputs
        const loaded = queryRun ? null : await index;
        if (loaded && 'error' in loaded) throw new Error(`Replay index failed to load: ${loaded.error}`);
        const name = resolveRun(queryRun, indexOf(loaded));
        if (!name) throw new Error(queryRun ? badIdMessage('recording name', queryRun) : 'No recording selected: add ?run=<name> (letters, digits, - and _, up to 64 characters) or publish /replay/index.json');
        if (cancelled) return;
        setRun(name);
        const src = createReplaySource({ base: replayBase(name), fetch: realFetch, speed, index });
        attach(src);
        // один manifest.json на старт: из него и счётчики, и сеть
        const [m, outputs] = await Promise.all([src.manifest(), src.outputs()]);
        if (cancelled) return;
        setMeta({ jobId: null, totalFrames: m.frames, price: m.price, anchor: null, outputs });
        setNetwork(m.network);
      })().catch((e) => !cancelled && setError(msg(e)));
    }
    return () => {
      cancelled = true;
      unsub();
    };
  }, [mode, queryRun, speed, jobId, replayRun, badJob]);

  const startLive = useCallback((id: string) => {
    history.replaceState(null, '', location.pathname + withJob(location.search, id));
    if (id !== jobId) dispatch({ type: 'reset' }); // тем же рендером, что и setJobId: ни одного кадра с view прежнего джоба
    setJobId(id);
  }, [jobId]);
  const resetJob = useCallback(() => {
    history.replaceState(null, '', location.pathname + withJob(location.search, null));
    dispatch({ type: 'reset' });
    setJobId(null);
  }, []);
  const startReplay = useCallback(() => setReplayRun((n) => n + 1), []);

  const cur = metaFor(meta, mode === 'live' ? jobId : null);
  const value = useMemo<JobSession>(
    () => ({ mode, view, source, network, jobId, run, totalFrames: cur?.totalFrames ?? null, price: cur?.price ?? null, anchor: cur?.anchor ?? null, outputs: cur?.outputs ?? [], selectedK, error, networkDown, jobNotFound, startLive, resetJob, startReplay, select }),
    [mode, view, source, network, jobId, run, cur, selectedK, error, networkDown, jobNotFound, startLive, resetJob, startReplay],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useJobSession(): JobSession {
  const s = useContext(Ctx);
  if (!s) throw new Error('useJobSession outside JobSessionProvider');
  return s;
}
