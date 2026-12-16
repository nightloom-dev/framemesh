import { useState } from 'react';
import { useJobSession } from '../session.tsx';
import { formatCkb } from '../format.ts';
import { replayHref } from '../routes.ts';
import { useRoute } from '../nav.tsx';
import { parseSpeed } from '../session-logic.ts';
import { availableActions, isFinished, jobTitle, postJobAction, REPLAY_SPEEDS, type JobAction } from './controls.ts';
import './job-controls.css';

const LABEL: Record<JobAction, string> = { pause: 'Pause', resume: 'Resume', cancel: 'Cancel' };

export function JobControls() {
  const { view, mode, jobId, run, startReplay } = useJobSession();
  const speed = parseSpeed(useRoute().search);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = view.status;
  const available = availableActions(status);
  const replay = mode === 'replay';

  async function act(action: JobAction) {
    if (!jobId) return;
    setBusy(true);
    setError(null);
    try {
      await postJobAction(jobId, action);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel job-controls" data-testid="job-controls" data-status={status ?? ''}>
      <h1>{jobTitle(mode, jobId, run)}</h1>
      <p>
        Status: <span data-testid="job-status">{status ?? '—'}</span>
      </p>
      {replay ? (
        <>
          <div className="job-controls-buttons">
            <button type="button" className="primary" data-testid="replay-again" onClick={startReplay}>Play again</button>
            <span className="job-controls-speeds">
              Speed:{' '}
              {REPLAY_SPEEDS.map((s) => (
                <a key={s} href={replayHref(run, s)} data-testid={`replay-speed-${s}`} aria-current={s === speed ? 'true' : undefined}>{s}×</a>
              ))}
            </span>
          </div>
          <p className="job-controls-note">Recorded run: no payments are sent while you watch</p>
        </>
      ) : (
        <div className="job-controls-buttons">
          {available.map((a) => (
            <button key={a} type="button" data-testid={`job-${a}`} disabled={busy || !jobId} onClick={() => act(a)}>
              {LABEL[a]}
            </button>
          ))}
        </div>
      )}
      {!replay && isFinished(status) && <p><a className="button primary" href="/app/new">New render</a></p>}
      {error && <p className="job-controls-error" role="alert">{error}</p>}
      {status === 'paused' && (
        <p className="job-controls-paused">
          Artist remaining:{' '}
          <span className="num" data-testid="artist-remaining">
            {view.balances ? formatCkb(view.balances.artist) : '—'}
          </span>{' '}
          CKB. In-flight HTLCs settle; no new payments are sent.
        </p>
      )}
    </section>
  );
}
