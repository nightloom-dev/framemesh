import { useEffect, useRef, useState } from 'react';
import { useJobSession } from '../session.tsx';
import { replayBase } from '../session-logic.ts';
import type { AnchorResponse } from '@framemesh/protocol';
import { explorerTxUrl, postJson } from '../api.ts';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion } from '../verify/index.ts';
import { progress } from '../verify/logic.ts';
import { mp4Plan, pollAnchor, replayOutputs } from './anchor.ts';
import './job-output.css';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// key=jobId: локальное состояние (tx, status, err) пересоздаётся в том же рендере, что и смена джоба
export function JobOutput() {
  return <JobOutputBody key={useJobSession().jobId} />;
}

function JobOutputBody() {
  const { mode, view, network, jobId, run, anchor: savedAnchor } = useJobSession();
  const replay = mode === 'replay';
  const [base, setBase] = useState<string | null>(null); // live: /api/jobs/:id, replay: /replay/<run>
  const [files, setFiles] = useState({ mp4: !replay, zip: !replay });
  const [tx, setTx] = useState<string | null>(null);
  const [status, setStatus] = useState<'pending' | 'committed' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const alive = useRef(false); // false после размонтирования (в т.ч. смены джоба): поздний ответ POST не стартует опрос
  const stopPoll = useRef<() => void>(() => {});

  const startPoll = (id: string) => {
    stopPoll.current();
    stopPoll.current = pollAnchor(id, (a) => setStatus(a.status), (e) => setErr(msg(e)));
  };

  // размонтирование (в том числе смена джоба по key): стоп опроса
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopPoll.current();
    };
  }, []);

  // после перезагрузки вкладки anchor приходит из JobInfo сессии (отдельного GET /api/jobs/:id нет)
  useEffect(() => {
    if (replay || !jobId || !savedAnchor) return;
    setTx(savedAnchor.tx_hash);
    setStatus(savedAnchor.status);
    if (savedAnchor.status === 'pending') startPoll(jobId);
  }, [savedAnchor, jobId, replay]);

  useEffect(() => {
    if (!replay) return setBase(jobId && `/api/jobs/${encodeURIComponent(jobId)}`);
    if (!run) return setBase(null);
    let live = true;
    setBase(replayBase(run));
    replayOutputs(replayBase(run)).then((f) => live && setFiles(f));
    return () => {
      live = false;
    };
  }, [replay, jobId, run]);

  useCheckVersion();
  const passCount = progress(view.frames, (h) => checkStore.get(h)).done;
  const plan = replay ? (files.mp4 ? 'player' : 'unavailable') : mp4Plan(passCount, videoFailed);
  const showMp4 = plan === 'player' && (!replay || files.mp4);
  const noFrames = !replay && plan === 'none';

  const anchor = async () => {
    if (!jobId) return;
    setErr(null);
    try {
      const { tx_hash } = await postJson<AnchorResponse>(`/api/jobs/${encodeURIComponent(jobId)}/anchor`);
      if (!alive.current) return;
      setTx(tx_hash);
      setStatus('pending');
      startPoll(jobId);
    } catch (e) {
      if (alive.current) setErr(msg(e));
    }
  };

  return (
    <section className="panel area-job-output job-output" data-testid="job-output" data-status={view.status ?? ''}>
      <h2>Output</h2>
      {view.done && base && (
        <>
          {showMp4 && <video controls preload="none" src={`${base}/output.mp4`} onError={() => setVideoFailed(true)} data-testid="output-video" />}
          {!replay && plan === 'unavailable' && <p className="hint" data-testid="output-mp4-unavailable">MP4 is not available on this stand</p>}
          {noFrames && <p className="hint">No verified frames — nothing to download</p>}
          {replay && !files.mp4 && !files.zip && <p className="hint">This recording has no output files.</p>}
          <p className="links">
            {!noFrames && files.zip && <a href={`${base}/output.zip`} download data-testid="download-zip">Download ZIP</a>}
            {showMp4 && <a href={`${base}/output.mp4`} download data-testid="download-mp4">Download MP4</a>}
          </p>
          <button type="button" data-testid="anchor-button" disabled={replay || !jobId || status !== null} onClick={anchor}>
            Anchor Worker Reputation on CKB L1
          </button>
          {replay && <p className="hint">Anchoring is unavailable in Replay.</p>}
          {tx && (
            <p>
              <code>{tx}</code> <span data-testid="anchor-status">{status}</span>
              {network && (
                <>
                  {' '}
                  {explorerTxUrl(network.explorer_tx_url, tx) && (
                    <a href={explorerTxUrl(network.explorer_tx_url, tx)!} target="_blank" rel="noreferrer" data-testid="anchor-link">Explorer</a>
                  )}
                </>
              )}
            </p>
          )}
          {err && <p className="error">{err}</p>}
        </>
      )}
      <p>
        <a href="/framemesh_addon.py" download data-testid="addon-link">Download Add-on</a>
      </p>
    </section>
  );
}
