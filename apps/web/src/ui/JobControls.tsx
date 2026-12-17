import { useState } from 'react';
import { useJobSession } from '../session.tsx';
import { formatCkb } from '../format.ts';
import { replayHref } from '../routes.ts';
import { useRoute } from '../nav.tsx';
import { parseSpeed } from '../session-logic.ts';
import { availableActions, isFinished, jobSummary, jobTiming, jobTitle, postJobAction, REPLAY_SPEEDS, type JobAction } from './controls.ts';
import { NewRenderLink } from './NewRenderLink.tsx';
import { Status } from './Status.tsx';
import './job-controls.css';

const LABEL: Record<JobAction, string> = { pause: 'Pause', resume: 'Resume', cancel: 'Cancel' };

/** Крошка «Renders / <id>» и заголовок; общие для страницы джоба и её состояний без джоба. */
export function JobTitle() {
  const { mode, jobId, run } = useJobSession();
  return (
    <>
      <nav className="job-crumbs" aria-label="Breadcrumb">
        <a href="/app/renders">Renders</a>
        <span aria-hidden="true">/</span>
        <span>{(mode === 'live' ? jobId : run) ?? '—'}</span>
      </nav>
      <h1>{jobTitle(mode, jobId, run)}</h1>
    </>
  );
}

export function JobControls() {
  const { view, mode, jobId, run, totalFrames, price, networkDown, startReplay } = useJobSession();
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
      <div className="job-head">
        <div className="job-title"><JobTitle /></div>
        <div className="job-actions">
          {replay ? (
            <>
              <span className="segmented" role="group" aria-label="Playback speed">
                {REPLAY_SPEEDS.map((s) => (
                  <a key={s} href={replayHref(run, s)} data-testid={`replay-speed-${s}`} aria-current={s === speed ? 'true' : undefined}>{s}×</a>
                ))}
              </span>
              <button type="button" className="primary" data-testid="replay-again" onClick={startReplay}>Play again</button>
            </>
          ) : (
            <>
              {available.map((a) => (
                <button key={a} type="button" data-testid={`job-${a}`} disabled={busy || !jobId} onClick={() => act(a)}>
                  {LABEL[a]}
                </button>
              ))}
              {isFinished(status) && <NewRenderLink down={networkDown} />}
            </>
          )}
        </div>
      </div>
      <p className="job-meta num">
        {status ? <Status value={status} testid="job-status" /> : <span data-testid="job-status">—</span>}
        {[...jobSummary(view.frames, totalFrames, price), ...jobTiming(view)].map((t) => <span key={t}>{t}</span>)}
      </p>
      {replay && <p className="job-controls-note">Recording of a finished render. Playback sends no payments.</p>}
      {error && <p className="job-controls-error" role="alert">{error}</p>}
      {status === 'paused' && (
        <p className="job-controls-paused">
          Payments in flight settle, no new ones are sent. Artist has{' '}
          <span className="num" data-testid="artist-remaining">
            {view.balances ? formatCkb(view.balances.artist) : '—'}
          </span>{' '}
          CKB left in the channel.
        </p>
      )}
    </section>
  );
}
