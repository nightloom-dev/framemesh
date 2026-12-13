import { useEffect, useState } from 'react';
import { useJobSession } from '../session.tsx';
import { formatCkb } from '../format.ts';
import { availableActions, postJobAction, type JobAction } from './controls.ts';
import './job-controls.css';

const LABEL: Record<JobAction, string> = { pause: 'Pause', resume: 'Resume', cancel: 'Cancel' };
const ACTIONS: JobAction[] = ['pause', 'resume', 'cancel'];

export function JobControls() {
  const { view, mode, jobId } = useJobSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = view.status;
  const available = availableActions(status);
  const replay = mode === 'replay';

  // статус пришёл событием job_state — запрос отработал, блокировка снимается
  useEffect(() => setBusy(false), [status]);

  async function run(action: JobAction) {
    if (!jobId) return;
    setBusy(true);
    setError(null);
    try {
      await postJobAction((u, i) => fetch(u, i), jobId, action);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <section className="panel area-job-controls job-controls" data-testid="job-controls" data-status={status ?? ''}>
      <h2>Job</h2>
      <p>
        Status: <span data-testid="job-status">{status ?? '—'}</span>
      </p>
      <div className="job-controls-buttons">
        {ACTIONS.map((a) => (
          <button
            key={a}
            type="button"
            data-testid={`job-${a}`}
            disabled={replay || busy || !jobId || !available.includes(a)}
            title={replay ? 'Not available in Replay' : undefined}
            onClick={() => run(a)}
          >
            {LABEL[a]}
          </button>
        ))}
      </div>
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
