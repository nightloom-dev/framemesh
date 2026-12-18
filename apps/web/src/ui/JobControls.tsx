import { useState } from 'react';
import { useJobSession } from '../session.tsx';
import { formatCkb } from '../format.ts';
import { replayHref } from '../routes.ts';
import { useRoute } from '../nav.tsx';
import { parseSpeed } from '../session-logic.ts';
import { checkStore } from '../verify/store.ts';
import { useCheckVersion } from '../verify/index.ts';
import { progress } from '../verify/logic.ts';
import { availableActions, jobMoney, jobSummary, jobTiming, jobTitle, postJobAction, REPLAY_SPEEDS, type JobAction } from './controls.ts';
import { Status } from './Status.tsx';
import './job-controls.css';

const LABEL: Record<JobAction, string> = { pause: 'Pause', resume: 'Resume', cancel: 'Cancel' };
const ckb = (v: number | null) => (v == null ? '—' : `${formatCkb(v)} CKB`);

/** Строка рендера над кадром: заголовок, состояние, «N / всего verified», цена кадра, потрачено, потеряно; ниже — время. Без джоба — один заголовок. */
export function JobTitle() {
  const { view, mode, jobId, run, totalFrames, price } = useJobSession();
  useCheckVersion(); // «verified» считается по вердиктам браузера
  const status = view.status;
  const { done, total: seen } = progress(view.frames, (h) => checkStore.get(h));
  const money = jobMoney(view.frames, price);
  const timing = jobTiming(view);
  return (
    <div className="job-title" data-testid="job-title">
      <div className="job-line">
        <h1>{jobTitle(mode, jobId, run)}</h1>
        {status && <Status value={status} testid="job-status" />}
        {mode === 'replay' && <span className="badge replay">Recording</span>}
        {status && <span className="num" data-testid="job-verified"><b>{done} / {totalFrames ?? seen}</b> verified</span>}
      </div>
      {status && (
        <div className="job-line muted num">
          {price != null && <span>{formatCkb(price)} CKB per frame</span>}
          {money.spent != null && <span>spent {ckb(money.spent)}</span>}
          {money.lost > 0 && <span className="lost">lost {ckb(money.lost)}</span>}
          {timing.map((t) => <span key={t}>{t}</span>)}
        </div>
      )}
    </div>
  );
}

/** Левая колонка открытого рендера: сводка, управление (Live) или Play again и скорость (запись), New render. */
export function JobControls() {
  const { view, mode, jobId, totalFrames, price, startReplay, run } = useJobSession();
  const speed = parseSpeed(useRoute().search);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = view.status;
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
      <h2>This render</h2>
      <p className="job-meta num">
        {price != null && <span>{formatCkb(price)} CKB per frame</span>}
        {jobSummary(view.frames, totalFrames, price).map((t) => <span key={t}>{t}</span>)}
      </p>
      <div className="job-actions">
        {replay ? (
          <>
            <button type="button" className="primary" data-testid="replay-again" onClick={startReplay}>Play again</button>
            <span className="segmented" role="group" aria-label="Playback speed">
              {REPLAY_SPEEDS.map((s) => (
                <a key={s} href={replayHref(run, s)} data-testid={`replay-speed-${s}`} aria-current={s === speed ? 'true' : undefined}>{s}×</a>
              ))}
            </span>
          </>
        ) : (
          availableActions(status).map((a) => (
            <button key={a} type="button" className={a === 'cancel' ? undefined : 'primary'} data-testid={`job-${a}`} disabled={busy || !jobId} onClick={() => act(a)}>
              {LABEL[a]}
            </button>
          ))
        )}
        <a className="button" data-testid="new-render" href="/studio">{replay ? 'Back to testnet' : 'New render'}</a>
      </div>
      {replay && <p className="job-controls-note">Recording of a finished render. Playback sends no payments.</p>}
      {error && <p className="job-controls-error" role="alert">{error}</p>}
      {status === 'paused' && (
        <p className="job-controls-paused">
          Payments in flight settle, no new ones are sent. Artist has{' '}
          <span className="num" data-testid="artist-remaining">{view.balances ? formatCkb(view.balances.artist) : '—'}</span> CKB left in the channel.
        </p>
      )}
    </section>
  );
}
