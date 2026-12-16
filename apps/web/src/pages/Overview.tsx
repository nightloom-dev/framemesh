import { formatCkb, formatCkbShort } from '../format.ts';
import { JudgeSteps } from '../guide/Guide.tsx';
import { useNetwork } from '../network.tsx';
import { renderHref, replayHref } from '../routes.ts';
import { channelBalance } from '../ui/channel.ts';
import { useRenderRows } from './Renders.tsx';
import { StandOffline } from './StandOffline.tsx';
import './overview.css';

function Stand() {
  const { network } = useNetwork();
  if (!network) return <p className="muted" data-testid="stand-state">Checking the stand…</p>;
  const channel = network.channels.find((c) => c.from === 'artist' && c.to === 'hub');
  const balance = channel && channelBalance(channel, null).shannons;
  const ckb = (v: number) => <span className="num" title={`${formatCkb(v)} CKB`}>{formatCkbShort(v)}</span>;
  return (
    <section className="panel" data-testid="stand-state">
      <h2>{network.simulated ? 'Simulated network' : 'Live Pudge Testnet'}</h2>
      <p data-testid="artist-channel">
        Artist balance: {balance == null ? '—' : <>{ckb(balance)} CKB</>}
        {channel && <>, artist→hub channel capacity: {ckb(channel.capacity)} CKB</>}
      </p>
      <p className="muted">Whatever a render does not spend stays in the channel.</p>
    </section>
  );
}

function Recent() {
  const { rows } = useRenderRows(5);
  return (
    <section data-testid="recent-renders">
      <h2>Recent renders</h2>
      {rows.length ? (
        <ul>
          {rows.map((r) => (
            <li key={r.id}>
              <a href={renderHref(r.id)}>{r.title}</a> <span className="num">{r.id}</span>{r.status && <> — {r.status}</>}
            </li>
          ))}
        </ul>
      ) : (
        <p>No renders from this browser yet. <a className="button" href="/app/new">New render</a></p>
      )}
      {rows.length > 0 && <p><a href="/app/renders">All renders</a></p>}
    </section>
  );
}

export function Overview() {
  const { down } = useNetwork();
  return (
    <main className="page page-overview" data-testid="page-overview">
      <h1>Overview</h1>
      {down ? <StandOffline /> : <Stand />}
      <p className="actions">
        <a className="button" href="/app/new">New render</a>
        <a href={replayHref()}>Watch a recorded run</a>
      </p>
      <section>
        <h2>Judges&apos; 2-Minute Test</h2>
        <JudgeSteps />
      </section>
      <Recent />
    </main>
  );
}
