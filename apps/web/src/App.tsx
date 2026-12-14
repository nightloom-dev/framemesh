import { Guide } from './guide/Guide.tsx';
import { JobSessionProvider, useJobSession } from './session.tsx';
import { parseSessionQuery } from './session-logic.ts';
import { networkBadge } from './ui/channel.ts';
import { CbBanner } from './ui/CbBanner.tsx';
import { Inspector } from './ui/Inspector.tsx';
import { JobControls } from './ui/JobControls.tsx';
import { JobOutput } from './ui/JobOutput.tsx';
import { PaymentLog } from './ui/PaymentLog.tsx';
import { RoguePanel } from './ui/RoguePanel.tsx';
import { ScenePicker } from './ui/ScenePicker.tsx';
import { Timeline } from './ui/Timeline.tsx';
import { TopologyBar } from './ui/TopologyBar.tsx';

/** Единственный значок сети/режима (SPEC §9.1). На /guide сессии нет: «● Live» без сети. */
function ModeBadge({ guide }: { guide: boolean }) {
  return guide ? <span className="badge live" data-testid="mode-badge">● Live</span> : <SessionBadge />;
}

function SessionBadge() {
  const { mode, network } = useJobSession();
  const { text, simulated } = networkBadge(mode, network);
  return (
    <span className={mode === 'replay' ? 'badge replay' : simulated ? 'badge simulated' : 'badge live'} data-testid="mode-badge" data-simulated={simulated ? 'true' : undefined}>
      <span data-testid="network-badge">{text}</span>
    </span>
  );
}

function Header({ guide }: { guide: boolean }) {
  const replay = parseSessionQuery(location.search).mode === 'replay';
  return (
    <header className="header">
      <a className="brand" href="/">FrameMesh</a>
      <ModeBadge guide={guide} />
      <nav className="nav">
        <a href="/" aria-current={!guide && !replay ? 'page' : undefined}>Live</a>
        <a href="/?mode=replay" aria-current={!guide && replay ? 'page' : undefined}>Replay</a>
        <a href="/guide" aria-current={guide ? 'page' : undefined}>Guide</a>
      </nav>
    </header>
  );
}

export function App() {
  const guide = location.pathname === '/guide';
  return (
    <>
      {guide ? (
        <>
          <Header guide />
          <Guide />
        </>
      ) : (
        <JobSessionProvider>
          <Header guide={false} />
          <CbBanner />
          {/* job-controls выше остальных в DOM: на мобильной ширине он сверху; на десктопе позицию задаёт grid-area */}
          <main className="studio">
            <TopologyBar />
            <JobControls />
            <ScenePicker />
            <Timeline />
            <Inspector />
            <PaymentLog />
            <RoguePanel />
            <JobOutput />
          </main>
        </JobSessionProvider>
      )}
    </>
  );
}
