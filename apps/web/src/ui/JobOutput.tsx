import { useEffect, useRef, useState } from 'react';
import { useJobSession } from '../session.tsx';
import { parseSessionQuery, replayBase, resolveRun } from '../session-logic.ts';
import type { AnchorResponse } from '@framemesh/protocol';
import { explorerTxUrl, postJson } from '../api.ts';
import { mp4Plan, pollAnchor, replayOutputs } from './anchor.ts';
import './job-output.css';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function JobOutput() {
  const { mode, view, network, jobId } = useJobSession();
  const replay = mode === 'replay';
  const [base, setBase] = useState<string | null>(null); // live: /api/jobs/:id, replay: /replay/<run>
  const [files, setFiles] = useState({ mp4: !replay, zip: !replay });
  const [tx, setTx] = useState<string | null>(null);
  const [status, setStatus] = useState<'pending' | 'committed' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const jobRef = useRef(jobId);
  jobRef.current = jobId;
  const stopPoll = useRef<() => void>(() => {});

  // смена джоба и размонтирование: стоп опроса, сброс anchor
  useEffect(() => {
    setTx(null);
    setStatus(null);
    setErr(null);
    setVideoFailed(false);
    return () => stopPoll.current();
  }, [jobId]);

  useEffect(() => {
    if (!replay) return setBase(jobId && `/api/jobs/${encodeURIComponent(jobId)}`);
    let live = true;
    (async () => {
      const { run } = parseSessionQuery(location.search);
      const index = run ? null : await fetch('/replay/index.json').then((r) => (r.ok ? r.json() : null), () => null);
      const name = resolveRun(run, index);
      if (!name || !live) return;
      setBase(replayBase(name));
      const f = await replayOutputs(replayBase(name));
      if (live) setFiles(f);
    })();
    return () => {
      live = false;
    };
  }, [replay, jobId]);

  const passCount = Object.values(view.frames).filter((a) => a.at(-1)?.verdict === 'PASS').length;
  const plan = replay ? (files.mp4 ? 'player' : 'unavailable') : mp4Plan(passCount, videoFailed);
  const showMp4 = plan === 'player' && (!replay || files.mp4);
  const noFrames = !replay && plan === 'none';

  const anchor = async () => {
    if (!jobId) return;
    setErr(null);
    try {
      const { tx_hash } = await postJson<AnchorResponse>(`/api/jobs/${encodeURIComponent(jobId)}/anchor`);
      if (jobRef.current !== jobId) return;
      setTx(tx_hash);
      setStatus('pending');
      stopPoll.current();
      stopPoll.current = pollAnchor(jobId, (a) => setStatus(a.status), (e) => setErr(msg(e)));
    } catch (e) {
      if (jobRef.current === jobId) setErr(msg(e));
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
