import { Fragment, useMemo, useState } from 'react';
import { useJobSession } from '../session.tsx';
import { formatCkb, shortHex } from '../format.ts';
import { loadRenders } from '../renders-history.ts';
import { replayHref } from '../routes.ts';
import { useRoute } from '../nav.tsx';
import { parseSpeed } from '../session-logic.ts';
import { availableActions, jobMoney, jobTiming, jobTitle, postJobAction, REPLAY_SPEEDS, type JobAction } from './controls.ts';
import { CopyButton } from './CopyButton.tsx';
import { Status } from './Status.tsx';
import './job-controls.css';

const LABEL: Record<JobAction, string> = { pause: 'Pause', resume: 'Resume', cancel: 'Cancel' };

/** Заголовок рендера: читаемое имя, короткий хеш с копированием, состояние; ниже — цена кадра, оплачено, потеряно, время. Счёт кадров — у вьюпорта. */
export function JobTitle() {
  const { view, mode, jobId, run, price } = useJobSession();
  const status = view.status;
  const scene = useMemo(() => (jobId ? loadRenders(localStorage).find((e) => e.job_id === jobId)?.scene : null), [jobId]);
  const money = jobMoney(view.frames, price);
  return (
    <div className="job-title" data-testid="job-title">
      <h1>{jobTitle(mode, scene)}</h1>
      {mode === 'live' && jobId && (
        <span className="job-id muted">
          <code title={jobId}>{shortHex(jobId, 8, 4)}</code>
          <CopyButton value={jobId} label="Copy render id" />
        </span>
      )}
      {mode === 'replay' && run && <span className="job-id muted">{run}</span>}
      {status && <Status value={status} testid="job-status" />}
      {status && (
        <dl className="kv num job-facts">
          {price != null && <><dt>Per frame</dt><dd>{formatCkb(price)} CKB</dd></>}
          {money.spent != null && <><dt>Paid</dt><dd>{formatCkb(money.spent)} CKB</dd></>}
          {money.lost > 0 && <><dt>Lost</dt><dd className="lost">{formatCkb(money.lost)} CKB</dd></>}
          {jobTiming(view).map((t) => <Fragment key={t.label}><dt>{t.label}</dt><dd title={t.title}>{t.value}</dd></Fragment>)}
        </dl>
      )}
    </div>
  );
}

/** Управление открытым рендером: Pause / Resume / Cancel (Live) или Play again и скорость (запись), New render. Главной кнопки здесь нет. */
export function JobControls() {
  const { view, mode, jobId, startReplay, run } = useJobSession();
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
    <section className="job-controls" data-testid="job-controls" data-status={status ?? ''}>
      <div className="job-actions">
        {replay ? (
          <>
            <button type="button" className="raised" data-testid="replay-again" onClick={startReplay}>Play again</button>
            <span className="job-speed" role="group" aria-label="Playback speed">
              {REPLAY_SPEEDS.map((s) => (
                <a key={s} className={s === speed ? 'inset' : 'raised'} href={replayHref(run, s)} data-testid={`replay-speed-${s}`} aria-current={s === speed ? 'true' : undefined}>{s}×</a>
              ))}
            </span>
          </>
        ) : (
          availableActions(status).map((a) => (
            <button key={a} type="button" className="raised" data-testid={`job-${a}`} disabled={busy || !jobId} onClick={() => act(a)}>
              {LABEL[a]}
            </button>
          ))
        )}
        <a className="button raised" data-testid="new-render" href="/studio">{replay ? 'Back to testnet' : 'New render'}</a>
      </div>
      {error && <p className="job-controls-error" role="alert">{error}</p>}
      {status === 'paused' && (
        <p className="muted num">
          You have <span data-testid="artist-remaining">{view.balances ? formatCkb(view.balances.artist) : '—'}</span> CKB left
        </p>
      )}
    </section>
  );
}
