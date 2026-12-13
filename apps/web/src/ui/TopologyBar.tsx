import type { NodeRole, WorkerId } from '@framemesh/protocol';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, shortHex } from '../format.ts';
import { useJobSession } from '../session.tsx';
import './topology-bar.css';

const ROLES: NodeRole[] = ['artist', 'hub', 'w1', 'w2', 'w3'];

export function TopologyBar() {
  const { view, network } = useJobSession();
  const cut = new Set(view.breakers.map((b) => b.worker));
  const b = view.balances;
  // local_balance стороны from: по событию balances, иначе из /api/network
  const local = (from: NodeRole, to: NodeRole, fallback: number) =>
    b ? (from === 'artist' ? b.artist : b.workers[to as WorkerId] ?? fallback) : fallback;
  return (
    <section className="panel area-topology-bar topology-bar" data-testid="topology-bar" data-status={view.status ?? ''}>
      <h2>Topology</h2>
      {!network ? (
        <p className="muted">Waiting for network info…</p>
      ) : (
        <>
          <ul className="nodes">
            {ROLES.map((role) => {
              const n = network.nodes.find((x) => x.role === role);
              return (
                <li key={role} className="node" data-testid={`node-${role}`} data-cut={cut.has(role as WorkerId) ? 'true' : undefined}>
                  <strong>{role}</strong>
                  <span className="num">{n ? shortHex(n.node_id) : '—'}</span>
                  {role === 'hub' && b && <span className="num">{formatCkb(b.hub)} CKB</span>}
                </li>
              );
            })}
          </ul>
          <ul className="channels">
            {network.channels.map((c) => (
              <li key={c.channel_id} data-testid={`channel-${c.from}-${c.to}`}>
                {c.from} → {c.to}: <span className="num">{formatCkb(local(c.from, c.to, c.local_balance))}</span> CKB
                {' · '}
                <a data-testid="funding-link" href={explorerTxUrl(network.explorer_tx_url, c.funding_tx)} target="_blank" rel="noreferrer">
                  funding tx <span className="num">{shortHex(c.funding_tx)}</span>
                </a>
              </li>
            ))}
          </ul>
          <p data-testid="hub-peers">
            Hub peers: <span className="num">{network.hub_peers.map((p) => shortHex(p)).join(', ') || '—'}</span>
          </p>
        </>
      )}
    </section>
  );
}
