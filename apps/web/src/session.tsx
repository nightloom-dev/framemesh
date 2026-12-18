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
  /** Replay recording name; null in Live and until one is picked */
  run: string | null;
  /** frames in the job: Replay from manifest.frames, Live from JobInfo.frames; null if unknown */
  totalFrames: number | null;
  /** frame price (Replay: manifest.price, Live: JobInfo.price); null if unknown */
  price: Shannons | null;
  /** anchor from JobInfo (Live), restored after a reload; null if absent or JobInfo is unavailable */
  anchor: AnchorInfo | null;
  /** Replay: the recording's output files (`mp4`, `zip`) from /replay/index.json; empty if none or unknown */
  outputs: readonly string[];
  selectedK: number | null;
  error: string | null;
  /** Live: /api/network is unavailable (retried with a growing interval of 5…30 s until it answers); always false in Replay */
  networkDown: boolean;
  /** Live: the coordinator does not know the job from the URL (404) */
  jobNotFound: boolean;
  startReplay(): void;
  select(k: number | null): void;
}

const Ctx = createContext<JobSession | null>(null);

const realFetch: FetchFn = (url, init) => fetch(url, init);
const createSocket = (path: string) =>
  new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${path}`) as unknown as SocketLike;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What the session plays: the job page takes it from the URL (ADR-0021). Changing parameters means a new provider `key`. */
export type SessionParams = { mode: 'live'; jobId: string } | { mode: 'replay'; run: string | null; speed: number };

export function JobSessionProvider(p: SessionParams & { children: ReactNode }) {
  const { mode, children } = p;
  const queryRun = p.mode === 'replay' ? p.run : null;
  const speed = p.mode === 'replay' ? p.speed : 1;
  // an invalid id never reaches requests: `..` would take them out of /api/jobs/; the error is shown as text
  const jobId = p.mode === 'live' && JOB_ID_RE.test(p.jobId) ? p.jobId : null;
  const badJob = p.mode === 'live' && !jobId ? p.jobId : null;
  const live = useNetwork();
  const [view, dispatch] = useReducer(jobReducer, initialJobView);
  const [source, setSource] = useState<JobSource | null>(null);
  const [replayNetwork, setNetwork] = useState<NetworkInfo | null>(null);
  const [replayRun, setReplayRun] = useState(0); // increments on every startReplay
  const [run, setRun] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ jobId: string | null; totalFrames: number; price: Shannons; anchor: AnchorInfo | null; outputs: string[] } | null>(null);
  const [selectedK, select] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobNotFound, setJobNotFound] = useState(false);

  // source and subscription: recreated on job change / Replay restart, unsubscribed in cleanup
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
        const index = fetchReplayIndex(realFetch); // one request per load: both default and outputs come from it
        const loaded = queryRun ? null : await index;
        if (loaded && 'error' in loaded) throw new Error(`Replay index failed to load: ${loaded.error}`);
        const name = resolveRun(queryRun, indexOf(loaded));
        if (!name) throw new Error(queryRun ? badIdMessage('recording name', queryRun) : 'No recording selected: add ?run=<name> (letters, digits, - and _, up to 64 characters) or publish /replay/index.json');
        if (cancelled) return;
        setRun(name);
        const src = createReplaySource({ base: replayBase(name), fetch: realFetch, speed, index });
        attach(src);
        // one manifest.json per start: both counters and network come from it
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
