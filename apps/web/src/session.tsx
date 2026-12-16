import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useState, type ReactNode } from 'react';
import { JOB_ID_RE, type AnchorInfo, type JobInfo, type NetworkInfo, type Shannons } from '@framemesh/protocol';
import { getJson } from './api.ts';
import { useNetwork } from './network.tsx';
import { createLiveSource, watchLive, type SocketLike } from './source/live.ts';
import { createReplaySource, fetchReplayIndex, indexOf } from './source/replay.ts';
import type { FetchFn, JobSource } from './source/types.ts';
import { initialJobView, jobReducer, type JobView } from './state/job.ts';
import { badIdMessage, jobNotFoundMessage, metaFor, replayBase, resolveRun, type Mode } from './session-logic.ts';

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
  /** Live: /api/network недоступен (повтор с ростом интервала 5…30 с, пока не ответит); в Replay всегда false */
  networkDown: boolean;
  /** Live: coordinator не знает джоб из адреса (404) */
  jobNotFound: boolean;
  startReplay(): void;
  select(k: number | null): void;
}

const Ctx = createContext<JobSession | null>(null);

const realFetch: FetchFn = (url, init) => fetch(url, init);
const createSocket = (path: string) =>
  new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${path}`) as unknown as SocketLike;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Что играет сессия: страница джоба берёт это из адреса (ADR-0021). Смена параметров — новый `key` у провайдера. */
export type SessionParams = { mode: 'live'; jobId: string } | { mode: 'replay'; run: string | null; speed: number };

export function JobSessionProvider(p: SessionParams & { children: ReactNode }) {
  const { mode, children } = p;
  const queryRun = p.mode === 'replay' ? p.run : null;
  const speed = p.mode === 'replay' ? p.speed : 1;
  // негодный id не уходит в запросы: `..` увёл бы их из /api/jobs/; ошибка — текстом
  const jobId = p.mode === 'live' && JOB_ID_RE.test(p.jobId) ? p.jobId : null;
  const badJob = p.mode === 'live' && !jobId ? p.jobId : null;
  const live = useNetwork();
  const [view, dispatch] = useReducer(jobReducer, initialJobView);
  const [source, setSource] = useState<JobSource | null>(null);
  const [replayNetwork, setNetwork] = useState<NetworkInfo | null>(null);
  const [replayRun, setReplayRun] = useState(0); // растёт на каждом startReplay
  const [run, setRun] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ jobId: string | null; totalFrames: number; price: Shannons; anchor: AnchorInfo | null; outputs: string[] } | null>(null);
  const [selectedK, select] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobNotFound, setJobNotFound] = useState(false);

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
        unsub = watchLive(src, (signal) => getJson<JobInfo>(`/api/jobs/${encodeURIComponent(jobId)}`, signal), {
          onEvent: dispatch,
          onError: (e) => setError(msg(e)),
          onInfo: (i) => (dispatch({ type: 'job_info', status: i.status, position: i.position, eta_s: i.eta_s }), setMeta({ jobId, totalFrames: i.frames, price: i.price, anchor: i.anchor ?? null, outputs: [] })),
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

  const startReplay = useCallback(() => setReplayRun((n) => n + 1), []);

  const network = mode === 'live' ? live.network : replayNetwork;
  const cur = metaFor(meta, mode === 'live' ? jobId : null);
  const value = useMemo<JobSession>(
    () => ({ mode, view, source, network, jobId, run, totalFrames: cur?.totalFrames ?? null, price: cur?.price ?? null, anchor: cur?.anchor ?? null, outputs: cur?.outputs ?? [], selectedK, error, networkDown: mode === 'live' && live.down, jobNotFound, startReplay, select }),
    [mode, view, source, network, jobId, run, cur, selectedK, error, live.down, jobNotFound, startReplay],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useJobSession(): JobSession {
  const s = useContext(Ctx);
  if (!s) throw new Error('useJobSession outside JobSessionProvider');
  return s;
}
