import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobInfo, ReplayIndex } from '@framemesh/protocol';
import { getJson } from '../api.ts';
import { useNetwork } from '../network.tsx';
import { loadRenders, removeRender, type RenderEntry } from '../renders-history.ts';
import { renderHref, replayHref } from '../routes.ts';
import { fetchReplayIndex, indexOf } from '../source/replay.ts';
import { INFO_TIMEOUT_MS, withTimeout } from '../source/types.ts';
import { NewRenderLink } from '../ui/NewRenderLink.tsx';
import { Notice } from '../ui/Notice.tsx';
import { Status } from '../ui/Status.tsx';
import { buildRows, replayRuns, watchStatuses, type RenderRow, type StatusResult } from './renders.ts';
import './renders.css';

/** История браузера (первые `limit`) и статусы с стенда; при `down` статусы не запрашиваются. */
export function useRenderRows(limit: number) {
  const { network, down } = useNetwork();
  const [history, setHistory] = useState<RenderEntry[]>(() => loadRenders(localStorage));
  const [statuses, setStatuses] = useState<Record<string, StatusResult>>({});
  const shown = useMemo(() => history.slice(0, limit), [history, limit]);
  const ids = shown.map((e) => e.job_id).join(',');
  const known = useRef(statuses);
  known.current = statuses;
  useEffect(
    () =>
      watchStatuses(
        // после Remove спрашиваем только тех, чей статус неизвестен (или не получен)
        { network, down, ids: ids ? ids.split(',').filter((id) => known.current[id]?.kind !== 'ok' && known.current[id]?.kind !== 'forgotten') : [] },
        (id, parent) => withTimeout(INFO_TIMEOUT_MS, (signal) => getJson<JobInfo>(`/api/jobs/${encodeURIComponent(id)}`, signal), parent),
        (id, s) => setStatuses((m) => ({ ...m, [id]: s })),
      ),
    [ids, network, down],
  );
  const remove = (id: string) => {
    removeRender(localStorage, id);
    setHistory(loadRenders(localStorage));
  };
  return { rows: buildRows(shown, statuses, down), remove };
}

/** Таблица рендеров. С `remove` — полная (проверено, цена, Remove) и со списком `renders-list`; без него — короткая, для Overview. */
export function RendersTable({ rows, remove }: { rows: RenderRow[]; remove?: (id: string) => void }) {
  return (
    <table className="table renders-table" data-testid={remove && 'renders-table'}>
      <thead>
        <tr>
          <th>Render</th><th>Status</th>
          {remove && <><th className="r">Verified</th><th className="r">Price, CKB</th></>}
          <th>Started</th>
          {remove && <th><span className="sr-only">Actions</span></th>}
        </tr>
      </thead>
      <tbody data-testid={remove && 'renders-list'}>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="render"><a href={renderHref(r.id)}><span>{r.title}</span> <code>{r.id}</code></a></td>
            <td>{r.status ? <Status value={r.status} /> : '—'}</td>
            {remove && <><td className="r num extra">{r.verified}</td><td className="r num extra">{r.price}</td></>}
            <td className="num nowrap started">{r.started}</td>
            {remove && <td className="r action">{r.forgotten && <button type="button" className="small" onClick={() => remove(r.id)}>Remove</button>}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RecordedRuns() {
  const [index, setIndex] = useState<ReplayIndex | null | 'loading' | 'error'>('loading');
  useEffect(() => {
    void fetchReplayIndex().then((r) => setIndex(r && 'error' in r ? 'error' : indexOf(r)));
  }, []);
  const runs = typeof index === 'object' ? replayRuns(index) : [];
  return (
    <section data-testid="recorded-runs">
      <h2>Recorded runs</h2>
      {index === 'loading' && <p className="muted">Loading…</p>}
      {index === 'error' && <p className="muted">Recorded runs are unavailable.</p>}
      {index !== 'loading' && index !== 'error' && !runs.length && <p className="muted">No recorded run yet.</p>}
      {runs.length > 0 && (
        <ul className="row-list">
          {runs.map((r) => (
            <li key={r.run}>
              <a href={replayHref(r.run)}>{r.run}</a>
              {r.isDefault && <span className="badge">Default</span>}
              <span className="muted">Replays in the browser, no payments are sent</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Renders() {
  const { down } = useNetwork();
  const { rows, remove } = useRenderRows(Infinity);
  return (
    <main className="page page-renders" data-testid="page-renders">
      <div className="page-head">
        <h1>Renders</h1>
        {rows.length > 0 && <NewRenderLink down={down} />}
      </div>
      {rows.length ? (
        <>
          <p className="muted intro">Started from this browser. The stand keeps no list per user.</p>
          <RendersTable rows={rows} remove={remove} />
        </>
      ) : (
        <Notice title="No renders yet" testid="renders-empty" actions={<NewRenderLink down={down} />}>
          Renders started from this browser appear here. The stand keeps no list per user.
        </Notice>
      )}
      <RecordedRuns />
    </main>
  );
}
