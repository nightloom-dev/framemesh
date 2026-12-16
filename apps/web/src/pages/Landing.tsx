import { replayHref } from '../routes.ts';
import './landing.css';

export function Landing() {
  return (
    <main className="page page-landing" data-testid="page-landing">
      <h1>FrameMesh</h1>
      <p>Pay-per-frame rendering: every frame is encrypted and unlocked only by payment.</p>
      <p className="actions">
        <a className="button" href="/app" data-testid="launch-app">Launch app</a>
        <a href={replayHref()} data-testid="watch-replay">Watch a recorded run</a>
        <a href="/guide">Judges&apos; 2-Minute Test</a>
      </p>
    </main>
  );
}
