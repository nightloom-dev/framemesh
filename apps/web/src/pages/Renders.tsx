import { loadRenders } from '../renders-history.ts';
import { renderHref, replayHref } from '../routes.ts';
import './renders.css';

export function Renders() {
  const renders = loadRenders(localStorage);
  return (
    <main className="page page-renders" data-testid="page-renders">
      <h1>Renders</h1>
      <p>Renders started in this browser (the stand keeps no list) and the recorded run.</p>
      <ul data-testid="renders-list">
        {renders.map((r) => (
          <li key={r.job_id}>
            <a href={renderHref(r.job_id)}>{r.job_id}</a> <span className="muted">{r.scene}</span>
          </li>
        ))}
      </ul>
      <p><a href={replayHref()}>Watch a recorded run</a></p>
    </main>
  );
}
