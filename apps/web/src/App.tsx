import { JobSessionProvider } from './session.tsx';
import { parseSessionQuery } from './session-logic.ts';
import { CbBanner } from './ui/CbBanner.tsx';
import { Inspector } from './ui/Inspector.tsx';
import { JobControls } from './ui/JobControls.tsx';
import { JobOutput } from './ui/JobOutput.tsx';
import { PaymentLog } from './ui/PaymentLog.tsx';
import { RoguePanel } from './ui/RoguePanel.tsx';
import { ScenePicker } from './ui/ScenePicker.tsx';
import { Timeline } from './ui/Timeline.tsx';
import { TopologyBar } from './ui/TopologyBar.tsx';

function Header({ guide }: { guide: boolean }) {
  const replay = parseSessionQuery(location.search).mode === 'replay';
  return (
    <header className="header">
      <a className="brand" href="/">FrameMesh</a>
      <span className={replay ? 'badge replay' : 'badge live'} data-testid="mode-badge">
        {replay ? 'Replay' : '● Live Pudge Testnet'}
      </span>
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
      <Header guide={guide} />
      {guide ? (
        <main className="page" data-testid="guide">
          <h1>Guide</h1>
          <p>Coming soon.</p>
        </main>
      ) : (
        <JobSessionProvider>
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
