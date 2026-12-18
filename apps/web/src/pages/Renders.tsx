import { useEffect, useRef, useState } from 'react';
import type { JobInfo, ReplayIndex } from '@framemesh/protocol';
import { explorerTxUrl, getJson } from '../api.ts';
import { formatExact, formatRelative, shortHex } from '../format.ts';
import { useNetwork } from '../network.tsx';
import { loadRenders, removeRender, type RenderEntry } from '../renders-history.ts';
import { fetchReplayIndex, indexOf } from '../source/replay.ts';
import { INFO_TIMEOUT_MS, withTimeout } from '../source/types.ts';
import { NewRenderLink } from '../ui/NewRenderLink.tsx';
import { Notice } from '../ui/Notice.tsx';
import { pollAnchor, postAnchor } from '../ui/anchor.ts';
import { CopyButton } from '../ui/CopyButton.tsx';
import { DownloadIcon, ExternalIcon } from '../ui/icons.tsx';
import { Status } from '../ui/Status.tsx';
import { statusTone } from '../ui/status.ts';
import { buildRows, filterCounts, matchesFilter, summarize, watchStatuses, type Bar, type RenderFilter, type RenderRow, type StatusResult } from './renders.ts';
import './renders.css';

/** Browser history and statuses from the stand; with `down` statuses are not requested. */
function useRenderRows() {
  const { network, down } = useNetwork();
  const [history, setHistory] = useState<RenderEntry[]>(() => loadRenders(localStorage));
  const [statuses, setStatuses] = useState<Record<string, StatusResult>>({});
  const [index, setIndex] = useState<ReplayIndex | null>(null);
  useEffect(() => {
    void fetchReplayIndex().then((r) => setIndex(indexOf(r)));
  }, []);
  const ids = history.map((e) => e.job_id).join(',');
  const known = useRef(statuses);
  known.current = statuses;
  useEffect(
    () =>
      watchStatuses(
        // after Remove, only ask for those whose status is unknown (or not received)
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
  return { rows: buildRows(history, statuses, down, index), remove };
}

const FILTERS: [RenderFilter, string][] = [['all', 'All'], ['complete', 'Complete'], ['paused', 'Paused'], ['breaker', 'Breaker trips']];

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** L1 receipt: tx is a shortened hash linking to the explorer (pending is polled until committed), a finished render without one gets the Get receipt button, the rest are empty. */
function Receipt({ row, explorer }: { row: RenderRow; explorer: string | undefined }) {
  const [posted, setPosted] = useState<string | null>(null);
  const [polled, setPending] = useState<boolean | null>(null); // null: not polled yet, take the status from the row
  const pending = polled ?? row.anchorPending;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const tx = posted ?? row.tx;
  // polling lives in an effect: a POST answer after the row unmounts does not start it
  useEffect(() => (tx && pending ? pollAnchor(row.id, (a) => setPending(a.status !== 'committed'), () => {}) : undefined), [tx, pending, row.id]);
  const anchor = async () => {
    setBusy(true);
    setErr(null);
    try {
      const { tx_hash } = await postAnchor(row.id);
      setPosted(tx_hash);
      setPending(true);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const url = tx && explorer ? explorerTxUrl(explorer, tx) : null;
  if (tx) {
    return (
      <>
        {url ? <a href={url} target="_blank" rel="noreferrer" title={tx} aria-label={`Receipt ${tx}`}><code>{shortHex(tx)}</code><ExternalIcon /></a> : <code title={tx}>{shortHex(tx)}</code>}
        {pending && <span className="muted"> pending</span>}
      </>
    );
  }
  if (row.canAnchor) {
    return (
      <>
        <button type="button" className="small" disabled={busy} onClick={anchor}>Get receipt</button>
        {err && <span className="renders-err caption" role="alert">{err}</span>}
      </>
    );
  }
  return null;
}

/** Render mark: one bar per frame. Verified is neutral light (the list has no frame colour), failed is hatched, no verdict is empty. */
const Barcode = ({ bars }: { bars: Bar[] }) => (
  <span className="renders-barcode inset" aria-hidden="true">
    {bars.map((b, k) => <i key={k} data-state={b} />)}
  </span>
);

/** "4 min ago", exact UTC on hover; updates once a minute. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function RenderTableRow({ row, remove, explorer, now }: { row: RenderRow; remove: (id: string) => void; explorer: string | undefined; now: number }) {
  return (
    <tr data-testid={row.recording ? 'recorded-run' : `render-row-${row.id}`}>
      <td className="render">
        <div className="who">
          <Barcode bars={row.bars} />
          <span className="what">
            <a href={row.href} aria-label={`${row.title} ${row.id}`}>{row.title}</a>
            {!row.recording && (
              <span className="rid caption">
                <code title={row.id}>{shortHex(row.id, 8, 4)}</code>
                <CopyButton value={row.id} label="Copy render id" />
              </span>
            )}
          </span>
        </div>
      </td>
      <td data-label="Status">{row.label && <Status value={row.label} tone={statusTone(row.status)} />}</td>
      <td className="r num" data-label="Frames">{row.frames}</td>
      <td className="r num" data-label="Paid, CKB">{row.paid}</td>
      <td className="r num lost" data-label="Lost, CKB">{row.lost && <><span>{row.lost}</span><span className="caption">{row.lostNote}</span></>}</td>
      <td data-label="Receipt">{!row.recording && <Receipt row={row} explorer={explorer} />}</td>
      <td className="nowrap" data-label="Started">{row.startedAt && <time dateTime={row.startedAt} title={formatExact(row.startedAt)}>{formatRelative(row.startedAt, now)}</time>}</td>
      <td className="r action">
        {row.download && <a className="icon-link" href={row.download} download aria-label={`Download ${row.id}`} title="Download frames"><DownloadIcon /></a>}
        {row.forgotten && <button type="button" className="small" onClick={() => remove(row.id)}>Remove</button>}
      </td>
    </tr>
  );
}

export function Renders() {
  const { network, down } = useNetwork();
  const { rows, remove } = useRenderRows();
  const now = useNow();
  const [filter, setFilter] = useState<RenderFilter>('all');
  const counts = filterCounts(rows);
  const shown = rows.filter((r) => matchesFilter(r, filter));
  const { paid, lost } = summarize(rows);
  return (
    <main className="page page-renders" data-testid="page-renders">
      <div className="page-head">
        <h1>Renders</h1>
        {rows.length > 0 && (
          <div className="segmented" role="group" aria-label="Filter renders">
            {FILTERS.map(([f, name]) => (
              <button key={f} type="button" data-testid={`filter-${f}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {name}{counts[f] > 0 && <span className="num muted"> {counts[f]}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {(paid || lost) && (
        <p className="muted intro" data-testid="renders-summary">
          {paid}{paid && lost && ' · '}{lost && <span className="renders-lost">{lost}</span>}
        </p>
      )}
      {rows.length === 0 && (
        <Notice title="No renders yet" testid="renders-empty" actions={<NewRenderLink down={down} />}>
          Renders you start in this browser appear here.
        </Notice>
      )}
      {rows.length > 0 && (
        <table className="table renders-table renders-full" data-testid="renders-table">
          <thead>
            <tr>
              <th>Render</th><th>Status</th><th className="r">Frames</th><th className="r">Paid, CKB</th><th className="r">Lost, CKB</th>
              <th>Receipt</th><th>Started</th><th className="r"><span className="sr-only">Download</span></th>
            </tr>
          </thead>
          <tbody data-testid="renders-list">
            {shown.map((r) => <RenderTableRow key={`${r.recording}:${r.id}`} row={r} remove={remove} explorer={network?.explorer_tx_url} now={now} />)}
          </tbody>
        </table>
      )}
      {rows.length > 0 && shown.length === 0 && (
        <p className="renders-nomatch" data-testid="renders-no-match">
          No renders match this filter. <button type="button" className="small" onClick={() => setFilter('all')}>Show all</button>
        </p>
      )}
    </main>
  );
}
