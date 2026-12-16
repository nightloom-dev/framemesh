import { useJobSession, JobSessionProvider, type SessionParams } from '../session.tsx';
import { replayHref } from '../routes.ts';
import { CbBanner } from '../ui/CbBanner.tsx';
import { Inspector } from '../ui/Inspector.tsx';
import { JobControls } from '../ui/JobControls.tsx';
import { JobOutput } from '../ui/JobOutput.tsx';
import { PaymentLog } from '../ui/PaymentLog.tsx';
import { RoguePanel } from '../ui/RoguePanel.tsx';
import { Timeline } from '../ui/Timeline.tsx';
import { TopologyBar } from '../ui/TopologyBar.tsx';
import './job.css';

/** Состояния джоба, которые раньше показывал ScenePicker: очередь, ошибка сессии, «джоб не найден». */
function JobState() {
  const { view, error, jobNotFound } = useJobSession();
  const queued = view.status === 'queued';
  if (!queued && !error) return null;
  return (
    <section className="panel area-job-state job-state">
      {queued && (
        <p data-testid="queue-info">
          Queued{view.position != null && <> — position <span className="num">{view.position}</span></>}
          {view.eta_s != null && <>, ETA <span className="num">{view.eta_s}</span> s</>}{' '}
          <a data-testid="watch-replay" href={replayHref()}>Watch Replay</a>
        </p>
      )}
      {error && <p className="err" role="alert" data-testid="session-error">{error}</p>}
      {jobNotFound && <a className="button" data-testid="job-reset" href="/app/new">Start a new render</a>}
    </section>
  );
}

function JobTopology() {
  const { view, network, networkDown } = useJobSession();
  return <TopologyBar network={network} down={networkDown} balances={view.balances} cut={view.breakers.map((b) => b.worker)} status={view.status} />;
}

function JobBody({ title }: { title: string }) {
  return (
    <main className="job-page" data-testid="page-job">
      <h1>{title}</h1>
      <CbBanner />
      {/* job-controls выше остальных в DOM: на мобильной ширине он сверху; на десктопе позицию задаёт grid-area */}
      <div className="studio">
        <JobTopology />
        <JobControls />
        <JobState />
        <Timeline />
        <Inspector />
        <PaymentLog />
        <RoguePanel />
        <JobOutput />
      </div>
    </main>
  );
}

/** Страница джоба (Live) и записи (Replay): сессия живёт, пока открыта страница; другой джоб или запись — новая сессия. */
export function JobPage(p: SessionParams) {
  const key = p.mode === 'live' ? `live:${p.jobId}` : `replay:${p.run ?? ''}:${p.speed}`;
  return (
    <JobSessionProvider key={key} {...p}>
      <JobBody title={p.mode === 'live' ? 'Render' : 'Recorded run'} />
    </JobSessionProvider>
  );
}
