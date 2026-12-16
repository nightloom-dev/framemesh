import { useJobSession, JobSessionProvider, type SessionParams } from '../session.tsx';
import { replayHref } from '../routes.ts';
import { jobTitle, pageState } from '../ui/controls.ts';
import { NetworkStrip } from '../ui/NetworkStrip.tsx';
import { StandOffline } from './StandOffline.tsx';
import { CbBanner } from '../ui/CbBanner.tsx';
import { Inspector } from '../ui/Inspector.tsx';
import { JobControls } from '../ui/JobControls.tsx';
import { JobOutput } from '../ui/JobOutput.tsx';
import { PaymentLog } from '../ui/PaymentLog.tsx';
import { RoguePanel } from '../ui/RoguePanel.tsx';
import { Timeline } from '../ui/Timeline.tsx';
import './job-page.css';

/** Очередь, ошибка сессии, «джоб не найден» и Replay без записи; области джоба при этом не рисуются (кроме очереди — там шапка). */
function JobState({ state }: { state: 'queued' | 'error' | 'job' }) {
  const { view, error, jobNotFound, mode } = useJobSession();
  if (state === 'job' && !error) return null;
  return (
    <section className="panel area-job-state job-state">
      {state === 'queued' && (
        <p data-testid="queue-info">
          Queued{view.position != null && <> — position <span className="num">{view.position}</span></>}
          {view.eta_s != null && <>, ETA <span className="num">{view.eta_s}</span> s</>}{' '}
          <a data-testid="watch-replay" href={replayHref()}>Watch Replay</a>
        </p>
      )}
      {error && <p className="err" role="alert" data-testid="session-error">{error}</p>}
      {jobNotFound && <a className="button" data-testid="job-reset" href="/app/new">Start a new render</a>}
      {mode === 'replay' && state === 'error' && <a className="button" href="/app">Back to the app</a>}
    </section>
  );
}

function JobBody() {
  const { view, network, networkDown, mode, jobId, run, error, jobNotFound, selectedK } = useJobSession();
  const state = pageState({ mode, status: view.status, error, jobNotFound, networkDown, jobId });
  if (state === 'error' || state === 'offline') {
    return (
      <main className="job-page" data-testid="page-job">
        <h1>{jobTitle(mode, jobId, run)}</h1>
        <div className="job-grid">{state === 'offline' ? <StandOffline /> : <JobState state="error" />}</div>
      </main>
    );
  }
  const live = mode === 'live';
  const inspector = selectedK !== null;
  return (
    <main className="job-page" data-testid="page-job">
      <div className="job-grid">
        <JobControls />
        <CbBanner />
        {state === 'job' && <NetworkStrip network={network} down={networkDown} balances={view.balances} cut={view.breakers.map((b) => b.worker)} status={view.status} />}
        {live && state === 'job' && <RoguePanel />}
        <JobState state={state} />
        {state === 'job' && (
          <>
            <div className={`job-frames${inspector ? ' has-inspector' : ''}`}>
              <Timeline />
              {inspector ? <Inspector /> : <p className="job-hint">Select a frame to inspect its payment and verification</p>}
            </div>
            <PaymentLog />
            <JobOutput />
          </>
        )}
      </div>
    </main>
  );
}

/** Страница джоба (Live) и записи (Replay): сессия живёт, пока открыта страница; другой джоб или запись — новая сессия. */
export function JobPage(p: SessionParams) {
  const key = p.mode === 'live' ? `live:${p.jobId}` : `replay:${p.run ?? ''}:${p.speed}`;
  return (
    <JobSessionProvider key={key} {...p}>
      <JobBody />
    </JobSessionProvider>
  );
}
