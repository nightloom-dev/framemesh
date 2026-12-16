import { formatCkb, formatCkbShort } from '../format.ts';
import { JudgeSteps } from '../guide/Guide.tsx';
import { useNetwork } from '../network.tsx';
import { replayHref } from '../routes.ts';
import { artistChannel } from '../ui/channel.ts';
import { NewRenderLink } from '../ui/NewRenderLink.tsx';
import { Status } from '../ui/Status.tsx';
import { RendersTable, useRenderRows } from './Renders.tsx';
import { StandOffline } from './StandOffline.tsx';
import './overview.css';

/** Три числа стенда: баланс Artist, ёмкость его канала и сеть. */
function Stand() {
  const { network } = useNetwork();
  if (!network) return <p className="muted" data-testid="stand-state">Checking the stand…</p>;
  const { channel, balance } = artistChannel(network);
  const ckb = (v: number | null | undefined) => (v == null ? <span className="stat-value">—</span> : <span className="stat-value num" title={`${formatCkb(v)} CKB`}>{formatCkbShort(v)} CKB</span>);
  return (
    <div data-testid="stand-state">
      <ul className="stats" data-testid="artist-channel">
        <li className="stat">
          <span className="stat-label">Artist balance</span>
          {ckb(balance)}
          <span className="stat-note">What a render does not spend stays here</span>
        </li>
        <li className="stat">
          <span className="stat-label">Artist → Hub channel</span>
          {ckb(channel?.capacity)}
          <span className="stat-note">Capacity</span>
        </li>
        <li className="stat">
          <span className="stat-label">Stand</span>
          <span className="stat-value"><Status value="Online" tone="ok" /></span>
          <span className="stat-note">{network.simulated ? 'Simulated network' : 'CKB Pudge Testnet'}</span>
        </li>
      </ul>
    </div>
  );
}

function Recent() {
  const { rows } = useRenderRows(5);
  return (
    <section data-testid="recent-renders">
      <div className="section-head">
        <h2>Recent renders</h2>
        {rows.length > 0 && <a href="/app/renders">All renders</a>}
      </div>
      {rows.length ? <RendersTable rows={rows} /> : <p className="muted">Nothing yet. Renders started from this browser appear here.</p>}
    </section>
  );
}

export function Overview() {
  const { down } = useNetwork();
  return (
    <main className="page page-overview" data-testid="page-overview">
      <div className="page-head">
        <h1>Overview</h1>
        <span className="actions">
          {!down && <a className="button" href={replayHref()}>Watch a recorded run</a>}
          <NewRenderLink down={down} />
        </span>
      </div>
      {down ? <StandOffline /> : <Stand />}
      <JudgeSteps />
      <Recent />
    </main>
  );
}
