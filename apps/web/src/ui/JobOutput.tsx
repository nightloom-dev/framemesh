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
import { useFinale } from '../light/index.ts';
import './job-output.css';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// key=jobId: local state (tx, status, err) is recreated in the same render as the job change
export function JobOutput() {
  const { jobId, view } = useJobSession();
  return Object.keys(view.frames).length > 0 ? <JobOutputBody key={jobId} /> : null; // output strip only once there are frames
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
  const [playing, setPlaying] = useState(false);
  const [receipt, setReceipt] = useState(false);
  const alive = useRef(false); // false after unmount (including a job change): a late POST response does not start polling
  const stopPoll = useRef<() => void>(() => {});

  const startPoll = (id: string) => {
    stopPoll.current();
    stopPoll.current = pollAnchor(id, (a) => setStatus(a.status), (e) => setErr(msg(e)));
  };

  // unmount (including a job change via key): stop polling
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopPoll.current();
    };
  }, []);

  // after a tab reload, anchor comes from the session's JobInfo (there is no separate GET /api/jobs/:id)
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

  // the poster is a frame already decrypted in the browser: no requests to output.mp4 until Play is pressed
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
  const done = view.done;
  const ended = done || view.status === 'cancelled' || view.status === 'failed'; // output.zip/mp4 are served for any final status
  const zip = base && !noFrames && files.zip ? `${base}/output.zip` : null;
  // render finished: download becomes the primary button; while the finale plays, it waits for it to end
  const finale = useFinale();
  const primary = !done || finale !== 'running';
  const meta = !ended
    ? 'Available when the render completes.'
    : !done
      ? 'The render stopped before all frames were verified: no receipt.'
      : replay && !tx
        ? 'A recording cannot publish a receipt.'
        : passCount > 0
          ? size && `${size.width}×${size.height}`
          : 'No verified frames, nothing to download.';
  return (
    <section className="panel job-output" data-testid="job-output" data-status={view.status ?? ''} data-surface>
      {playing && showMp4 && base && <video controls autoPlay poster={poster} src={`${base}/output.mp4`} onError={() => setVideoFailed(true)} data-testid="output-video" />}
      {plan === 'unavailable' && <p className="hint" data-testid="output-mp4-unavailable">MP4 is not available.</p>}
      {replay && !files.mp4 && !files.zip && <p className="hint">This recording has no output files.</p>}
      <div className="strip">
        {ended && zip ? (
          <a className={primary ? 'button primary' : 'button'} href={zip} download data-testid="download-zip"><DownloadIcon />Download frames</a>
        ) : (
          <button type="button" disabled data-testid="download-zip-off"><DownloadIcon />Download frames</button>
        )}
        <button type="button" data-testid="play-button" disabled={!ended || !showMp4} aria-pressed={playing} onClick={() => setPlaying(!playing)}>{playing ? 'Stop' : 'Play'}</button>
        <button type="button" data-testid="anchor-button" disabled={!done || replay || !jobId || status !== null} onClick={anchor}>
          {status === 'committed' ? 'Receipt published' : status === 'pending' ? 'Publishing receipt…' : 'Publish receipt'}
        </button>
        {tx && (
          <span className="anchor-tx">
            <code title={tx}>tx {shortHex(tx, 8, 6)}</code>
            <CopyButton value={tx} label="Copy transaction hash" />
            {status && <Status value={status} testid="anchor-status" />}
            {explorer && <a href={explorer} target="_blank" rel="noreferrer" data-testid="anchor-link">Explorer<ExternalIcon /></a>}
            <button type="button" data-testid="receipt-toggle" aria-expanded={receipt} onClick={() => setReceipt(!receipt)}>{receipt ? 'Hide receipt' : 'Show receipt'}</button>
          </span>
        )}
      </div>
      <p className="hint output-meta num" data-testid="output-meta">
        {meta}
        {ended && showMp4 && base && <>{meta && ' · '}<a href={`${base}/output.mp4`} download data-testid="download-mp4">Download MP4</a></>}
      </p>
      {receipt && tx && (
        <dl className="receipt kv num inset" data-testid="receipt">
          <dt>Render</dt><dd>{jobId ?? run}</dd>
          <dt>Verified frames</dt><dd>{passCount}</dd>
          <dt>Breaker trips</dt><dd>{view.breakers.length}</dd>
          <dt>Transaction</dt><dd title={tx}>{shortHex(tx, 10, 8)}</dd>
          <dt>Status</dt><dd>{status ?? 'pending'}</dd>
        </dl>
      )}
      {err && <p className="error" role="alert">{err}</p>}
    </section>
  );
}
