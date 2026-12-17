import { useEffect, useRef, useState } from 'react';
import { useJobSession } from '../session.tsx';
import { replayBase } from '../session-logic.ts';
import { explorerTxUrl } from '../api.ts';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion } from '../verify/index.ts';
import { pngSize, posterPng, progress } from '../verify/logic.ts';
import { mp4Plan, mp4Source, pollAnchor, postAnchor } from './anchor.ts';
import { CopyButton } from './CopyButton.tsx';
import { DownloadIcon, ExternalIcon } from './icons.tsx';
import { Status } from './Status.tsx';
import { shortHex } from '../format.ts';
import './job-output.css';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// key=jobId: локальное состояние (tx, status, err) пересоздаётся в том же рендере, что и смена джоба
export function JobOutput() {
  const { jobId, view } = useJobSession();
  return view.done ? <JobOutputBody key={jobId} /> : null; // рисуется, только когда есть что показать
}

function JobOutputBody() {
  const { mode, view, network, jobId, run, anchor: savedAnchor, outputs } = useJobSession();
  const replay = mode === 'replay';
  const files = { mp4: !replay || outputs.includes('mp4'), zip: !replay || outputs.includes('zip') };
  const [base, setBase] = useState<string | null>(null); // live: /api/jobs/:id, replay: /replay/<run>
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
    setBase(replayBase(run));
  }, [replay, jobId, run]);

  useCheckVersion();
  const passCount = progress(view.frames, (h) => checkStore.get(h)).done;
  const plan = mp4Plan(mp4Source(replay, outputs, passCount), videoFailed);
  const showMp4 = plan === 'player';
  const noFrames = !replay && plan === 'none';

  // заставка — кадр, уже расшифрованный в браузере: к output.mp4 до нажатия Play запросов нет
  const png = posterPng(view.frames, (h) => checkStore.get(h)?.result);
  const size = png ? pngSize(png) : null;
  const [poster, setPoster] = useState<string>();
  useEffect(() => {
    if (!png) return;
    const url = URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }));
    setPoster(url);
    return () => URL.revokeObjectURL(url);
  }, [png]);

  const anchor = async () => {
    if (!jobId) return;
    setErr(null);
    try {
      const { tx_hash } = await postAnchor(jobId);
      if (!alive.current) return;
      setTx(tx_hash);
      setStatus('pending');
      startPoll(jobId);
    } catch (e) {
      if (alive.current) setErr(msg(e));
    }
  };

  const explorer = tx && network ? explorerTxUrl(network.explorer_tx_url, tx) : null;
  return (
    <section className="panel job-output" data-testid="job-output" data-status={view.status ?? ''}>
      <h2>Output</h2>
      {base && (
        <>
          {showMp4 && <video controls preload="none" poster={poster} src={`${base}/output.mp4`} onError={() => setVideoFailed(true)} data-testid="output-video" />}
          {plan === 'unavailable' && <p className="hint" data-testid="output-mp4-unavailable">MP4 is not available.</p>}
          {noFrames && <p className="hint">No verified frames, nothing to download.</p>}
          {replay && !files.mp4 && !files.zip && <p className="hint">This recording has no output files.</p>}
          {passCount > 0 && (
            <p className="output-meta num" data-testid="output-meta">
              {passCount} verified {passCount === 1 ? 'frame' : 'frames'}{size && `, ${size.width}×${size.height}`}
            </p>
          )}
          <p className="links">
            {showMp4 && <a className="button" href={`${base}/output.mp4`} download data-testid="download-mp4"><DownloadIcon />Download MP4</a>}
            {!noFrames && files.zip && <a className="button" href={`${base}/output.zip`} download data-testid="download-zip"><DownloadIcon />Download ZIP</a>}
          </p>
          <div className="anchor">
            <h3>Reputation on CKB L1</h3>
            <p className="hint">Anchoring updates the Reputation Cell on CKB L1 in one transaction: per-worker counters and the receipt of this job.</p>
            <div className="anchor-row">
              <button type="button" data-testid="anchor-button" disabled={replay || !jobId || status !== null} onClick={anchor}>
                Anchor Worker Reputation on CKB L1
              </button>
              {replay && <span className="hint">Not available in a recording: anchoring sends a transaction.</span>}
              {tx && (
                <span className="anchor-tx">
                  <code title={tx}>{shortHex(tx, 10, 8)}</code>
                  <CopyButton value={tx} label="Copy transaction hash" />
                  {status && <Status value={status} testid="anchor-status" />}
                  {explorer && <a href={explorer} target="_blank" rel="noreferrer" data-testid="anchor-link">Explorer<ExternalIcon /></a>}
                </span>
              )}
            </div>
          </div>
          {err && <p className="error" role="alert">{err}</p>}
        </>
      )}
    </section>
  );
}
