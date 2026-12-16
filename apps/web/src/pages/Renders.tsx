import { useEffect, useMemo, useState } from 'react';
import type { JobInfo, ReplayIndex } from '@framemesh/protocol';
import { getJson } from '../api.ts';
import { useNetwork } from '../network.tsx';
import { loadRenders, removeRender, type RenderEntry } from '../renders-history.ts';
import { loadReplayIndex } from '../guide/guide.ts';
import { renderHref, replayHref } from '../routes.ts';
import { indexOf } from '../source/replay.ts';
import { INFO_TIMEOUT_MS, withTimeout } from '../source/types.ts';
import { buildRows, loadStatuses, replayRuns, type JobStatus } from './renders.ts';
import './renders.css';

/** История браузера (первые `limit`) и статусы с стенда; при `down` статусы не запрашиваются. */
export function useRenderRows(limit: number) {
  const { down } = useNetwork();
  const [history, setHistory] = useState<RenderEntry[]>(() => loadRenders(localStorage));
  const [statuses, setStatuses] = useState<Record<string, JobStatus>>({});
  const shown = useMemo(() => history.slice(0, limit), [history, limit]);
  const ids = shown.map((e) => e.job_id).join(',');
  useEffect(() => {
    if (down || !ids) return;
    let stopped = false;
    void loadStatuses(
      ids.split(','),
      (id) => withTimeout(INFO_TIMEOUT_MS, (signal) => getJson<JobInfo>(`/api/jobs/${encodeURIComponent(id)}`, signal)),
      (id, s) => !stopped && setStatuses((m) => ({ ...m, [id]: s })),
    );
    return () => {
      stopped = true;
    };
  }, [ids, down]);
  const remove = (id: string) => {
    removeRender(localStorage, id);
    setHistory(loadRenders(localStorage));
  };
  return { rows: buildRows(shown, statuses, down), remove, total: history.length };
}

function RecordedRuns() {
  const [index, setIndex] = useState<ReplayIndex | null | 'loading' | 'error'>('loading');
  useEffect(() => {
    void loadReplayIndex().then((r) => setIndex(r && 'error' in r ? 'error' : indexOf(r)));
  }, []);
  const runs = typeof index === 'object' ? replayRuns(index) : [];
  return (
    <section data-testid="recorded-runs">
      <h2>Recorded runs</h2>
      {index === 'loading' && <p className="muted">Loading…</p>}
      {index === 'error' && <p className="muted">Recorded runs unavailable.</p>}
      {index !== 'loading' && index !== 'error' && !runs.length && <p className="muted">No recorded run yet.</p>}
      <ul>
        {runs.map((r) => (
          <li key={r.run}>
            <a href={replayHref(r.run)}>{r.run}</a>
            {r.isDefault && <span className="muted"> (default)</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Renders() {
  const { rows, remove } = useRenderRows(Infinity);
  return (
    <main className="page page-renders" data-testid="page-renders">
      <h1>Renders</h1>
      <p className="muted">Renders started from this browser; the stand keeps no list per user.</p>
      {rows.length ? (
        <table data-testid="renders-table">
          <thead><tr><th>Render</th><th>Status</th><th>Verified</th><th>Price per frame, CKB</th><th>Started</th><th /></tr></thead>
          <tbody data-testid="renders-list">
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.title}<br /><a className="num" href={renderHref(r.id)}>{r.id}</a></td>
                <td>{r.status ?? '—'}</td>
                <td className="num">{r.verified}</td>
                <td className="num">{r.price}</td>
                <td className="num">{r.started}</td>
                <td>{r.forgotten && <button type="button" onClick={() => remove(r.id)}>Remove</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p data-testid="renders-empty">No renders from this browser yet. <a className="button" href="/app/new">New render</a></p>
      )}
      <RecordedRuns />
    </main>
  );
}
