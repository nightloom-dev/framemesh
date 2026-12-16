import { useJobSession, JobSessionProvider, type SessionParams } from '../session.tsx';
import { replayHref } from '../routes.ts';
import { pageState } from '../ui/controls.ts';
import { NetworkStrip } from '../ui/NetworkStrip.tsx';
import { Notice } from '../ui/Notice.tsx';
import { StandOffline } from './StandOffline.tsx';
import { CbBanner } from '../ui/CbBanner.tsx';
import { Inspector } from '../ui/Inspector.tsx';
import { JobControls, JobTitle } from '../ui/JobControls.tsx';
import { JobOutput } from '../ui/JobOutput.tsx';
import { PaymentLog } from '../ui/PaymentLog.tsx';
import { RoguePanel } from '../ui/RoguePanel.tsx';
import { Timeline } from '../ui/Timeline.tsx';
import './job-page.css';

/** Очередь, ошибка сессии, «джоб не найден» и Replay без записи; области джоба при этом не рисуются (кроме очереди — там шапка). */
function JobState({ state }: { state: 'queued' | 'error' | 'job' }) {
  const { view, error, jobNotFound, mode } = useJobSession();
  // джоб идёт или стоит в очереди, а источник сообщил об ошибке: строка над областями, страница остаётся
  const line = error ? <p className="job-error" role="alert" data-testid="session-error">{error}</p> : null;
  if (state === 'queued') {
    return (
      <>
        {line}
        <Notice title="In the queue" testid="queue-info" actions={<a className="button" data-testid="watch-replay" href={replayHref()}>Watch a recorded run</a>}>
          The stand renders one job at a time.
          {view.position != null && <> Position <span className="num">{view.position}</span>.</>}
          {view.eta_s != null && <> About <span className="num">{view.eta_s}</span> s to start.</>}
        </Notice>
      </>
    );
  }
  if (state === 'job') return line;
  if (!error) return null;
  return (
    <Notice
      title={jobNotFound ? 'Render not found' : mode === 'replay' ? 'This recording cannot be played' : 'This render cannot be opened'}
      actions={
        <>
          {jobNotFound && <a className="button primary" data-testid="job-reset" href="/app/new">Start a new render</a>}
          {mode === 'replay' ? <a className="button" href="/app">Back to the app</a> : <a className="button" href="/app/renders">All renders</a>}
        </>
      }
    >
      <span role="alert" data-testid="session-error">{error}</span>
    </Notice>
  );
}

function JobBody() {
  const { view, network, networkDown, mode, jobId, error, jobNotFound, selectedK } = useJobSession();
  const state = pageState({ mode, status: view.status, error, jobNotFound, networkDown, jobId });
  if (state === 'error' || state === 'offline') {
    return (
      <main className="job-page" data-testid="page-job">
        <div className="job-grid">
          <header className="job-title"><JobTitle /></header>
          {state === 'offline' ? <StandOffline /> : <JobState state="error" />}
        </div>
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
              {inspector && <Inspector />}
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
