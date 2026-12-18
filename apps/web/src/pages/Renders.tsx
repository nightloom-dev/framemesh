import { useEffect, useMemo, useRef, useState } from 'react';
import type { JobInfo, ReplayIndex } from '@framemesh/protocol';
import { explorerTxUrl, getJson } from '../api.ts';
import { shortHex } from '../format.ts';
import { useNetwork } from '../network.tsx';
import { loadRenders, removeRender, type RenderEntry } from '../renders-history.ts';
import { fetchReplayIndex, indexOf } from '../source/replay.ts';
import { INFO_TIMEOUT_MS, withTimeout } from '../source/types.ts';
import { NewRenderLink } from '../ui/NewRenderLink.tsx';
import { Notice } from '../ui/Notice.tsx';
import { pollAnchor, postAnchor } from '../ui/anchor.ts';
import { DownloadIcon, ExternalIcon } from '../ui/icons.tsx';
import { Status } from '../ui/Status.tsx';
import { statusTone } from '../ui/status.ts';
import { buildRows, filterCounts, matchesFilter, summarize, watchStatuses, type RenderFilter, type RenderRow, type StatusResult } from './renders.ts';
import './renders.css';

/** История браузера (первые `limit`) и статусы с стенда; при `down` статусы не запрашиваются. */
export function useRenderRows(limit: number, withRecordings = false) {
  const { network, down } = useNetwork();
  const [history, setHistory] = useState<RenderEntry[]>(() => loadRenders(localStorage));
  const [statuses, setStatuses] = useState<Record<string, StatusResult>>({});
  const [index, setIndex] = useState<ReplayIndex | null>(null);
  useEffect(() => {
    if (withRecordings) void fetchReplayIndex().then((r) => setIndex(indexOf(r)));
  }, [withRecordings]);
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
  return { rows: buildRows(shown, statuses, down, index), remove };
}

/** Короткая таблица последних рендеров (Overview): без чисел и действий. */
export function RendersTable({ rows }: { rows: RenderRow[] }) {
  return (
    <table className="table renders-table">
      <thead>
        <tr><th>Render</th><th>Status</th><th>Started</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="render"><a href={r.href}><span>{r.title}</span> <code>{r.id}</code></a></td>
            <td>{r.status ? <Status value={r.status} /> : '—'}</td>
            <td className="num nowrap started">{r.started}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const FILTERS: [RenderFilter, string][] = [['all', 'All'], ['complete', 'Complete'], ['paused', 'Paused'], ['breaker', 'Breaker trips']];

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Квитанция на L1: tx — ссылка Anchored, готовый без неё — кнопка Anchor, не готовый — «after N / N». */
function Receipt({ row, explorer }: { row: RenderRow; explorer: string | undefined }) {
  const [posted, setPosted] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const stop = useRef<() => void>(() => {});
  useEffect(() => () => stop.current(), []);
  const anchor = async () => {
    setBusy(true);
    setErr(null);
    try {
      const { tx_hash } = await postAnchor(row.id);
      setPosted(tx_hash);
      setPending(true);
      stop.current = pollAnchor(row.id, (a) => setPending(a.status !== 'committed'), () => {});
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const tx = posted ?? row.tx;
  const url = tx && explorer ? explorerTxUrl(explorer, tx) : null;
  if (tx) {
    return (
      <>
        {url ? <a href={url} target="_blank" rel="noreferrer" title={tx}>Anchored<ExternalIcon /></a> : <span title={tx}>Anchored {shortHex(tx)}</span>}
        {pending && <span className="muted"> pending</span>}
      </>
    );
  }
  if (row.canAnchor) {
    return (
      <>
        <button type="button" className="small" disabled={busy} onClick={anchor}>Anchor</button>
        {err && <span className="renders-err" role="alert">{err}</span>}
      </>
    );
  }
  return row.anchorAfter ? <span className="muted">{row.anchorAfter}</span> : <>—</>;
}

function RenderTableRow({ row, remove, explorer }: { row: RenderRow; remove: (id: string) => void; explorer: string | undefined }) {
  return (
    <tr data-testid={row.recording ? 'recorded-run' : undefined}>
      <td className="render">
        <a href={row.href} aria-label={`${row.title} ${row.id}`}>
          {row.preview ? <img src={row.preview} alt="" width={48} height={27} /> : <span className="thumb" aria-hidden="true" />}
          <span className="what">
            <span><code title={row.id}>{shortHex(row.id, 8, 4)}</code>{row.recording && <span className="badge">Recording</span>}</span>
            <span className="muted">{row.title}</span>
          </span>
        </a>
      </td>
      <td data-label="Status">{row.label ? <Status value={row.label} tone={statusTone(row.status)} /> : '—'}</td>
      <td className="r num" data-label="Frames">{row.frames}</td>
      <td className="r num" data-label="Paid">{row.paid}</td>
      <td className="r num lost" data-label="Lost">{row.lost && <><span>{row.lost}</span><span className="muted">{row.lostNote}</span></>}</td>
      <td data-label="Receipt on L1">{row.recording ? '—' : <Receipt row={row} explorer={explorer} />}</td>
      <td className="num nowrap started" data-label="Started">{row.started}</td>
      <td className="r action">
        {row.download && <a className="icon-link" href={row.download} download aria-label={`Download ${row.id}`} title="Download frames"><DownloadIcon /></a>}
        {row.forgotten && <button type="button" className="small" onClick={() => remove(row.id)}>Remove</button>}
      </td>
    </tr>
  );
}

export function Renders() {
  const { network, down } = useNetwork();
  const { rows, remove } = useRenderRows(Infinity, true);
  const [filter, setFilter] = useState<RenderFilter>('all');
  const counts = filterCounts(rows);
  const shown = rows.filter((r) => matchesFilter(r, filter));
  const { line, lost } = summarize(rows);
  return (
    <main className="page page-renders" data-testid="page-renders">
      <div className="page-head">
        <h1>Renders</h1>
        {rows.length > 0 && (
          <div className="segmented" role="group" aria-label="Filter renders">
            {FILTERS.map(([f, name]) => (
              <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>{name} <span className="num">{counts[f]}</span></button>
            ))}
          </div>
        )}
      </div>
      {rows.length > 0 && (
        <p className="muted intro">
          {line}{lost && <> · <span className="renders-lost">{lost}</span></>}. Started from this browser; the stand keeps no list per user.
        </p>
      )}
      {rows.length === 0 && (
        <Notice title="No renders yet" testid="renders-empty" actions={<NewRenderLink down={down} />}>
          Renders started from this browser appear here. The stand keeps no list per user.
        </Notice>
      )}
      {rows.length > 0 && (
        <table className="table renders-table renders-full" data-testid="renders-table">
          <thead>
            <tr>
              <th>Render</th><th>Status</th><th className="r">Frames</th><th className="r">Paid</th><th className="r">Lost</th>
              <th>Receipt on L1</th><th>Started</th><th className="r">Download</th>
            </tr>
          </thead>
          <tbody data-testid="renders-list">
            {shown.map((r) => <RenderTableRow key={`${r.recording}:${r.id}`} row={r} remove={remove} explorer={network?.explorer_tx_url} />)}
          </tbody>
        </table>
      )}
      {rows.length > 0 && shown.length === 0 && (
        <p className="renders-nomatch" data-testid="renders-no-match">
          No renders match this filter. <button type="button" className="small" onClick={() => setFilter('all')}>Show all renders</button>
        </p>
      )}
    </main>
  );
}
