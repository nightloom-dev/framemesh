const AREAS = [
  ['topology-bar', 'Topology'],
  ['scene-picker', 'Scene'],
  ['timeline', 'Timeline'],
  ['payment-log', 'Payments'],
  ['inspector', 'Inspector'],
  ['rogue-panel', 'Inject Rogue Worker'],
  ['job-controls', 'Job'],
] as const;

function Header({ replay }: { replay: boolean }) {
  return (
    <header className="header">
      <a className="brand" href="/">FrameMesh</a>
      <span className={replay ? 'badge replay' : 'badge live'} data-testid="mode-badge">
        {replay ? 'Replay' : '● Live Pudge Testnet'}
      </span>
      <nav className="nav">
        <a href="/" aria-current={!replay ? 'page' : undefined}>Live</a>
        <a href="/?mode=replay" aria-current={replay ? 'page' : undefined}>Replay</a>
        <a href="/guide">Guide</a>
      </nav>
    </header>
  );
}

export function App() {
  const replay = new URLSearchParams(location.search).get('mode') === 'replay';
  const guide = location.pathname === '/guide';
  return (
    <>
      <Header replay={replay} />
      {guide ? (
        <main className="page" data-testid="guide">
          <h1>Guide</h1>
          <p>Coming soon.</p>
        </main>
      ) : (
        <main className="studio">
          {AREAS.map(([id, title]) => (
            <section key={id} className={`panel area-${id}`} data-testid={id}>
              <h2>{title}</h2>
            </section>
          ))}
        </main>
      )}
    </>
  );
}
