import type { NodeRole, WorkerId } from '@framemesh/protocol';
import { channelBalance, networkBadge } from './channel.ts';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, shortHex } from '../format.ts';
import { useJobSession } from '../session.tsx';
import './topology-bar.css';

const ROLES: NodeRole[] = ['artist', 'hub', 'w1', 'w2', 'w3'];

export function TopologyBar() {
  const { mode, view, network } = useJobSession();
  const badge = networkBadge(mode, network);
  const cut = new Set(view.breakers.map((b) => b.worker));
  const b = view.balances;
  return (
    <section className="panel area-topology-bar topology-bar" data-testid="topology-bar" data-status={view.status ?? ''}>
      <h2>Topology</h2>
      {badge && (
        <p className="badge live" data-testid="network-badge" data-simulated={badge.simulated ? 'true' : undefined}>{badge.text}</p>
      )}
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
            {network.channels.map((c) => {
              const bal = channelBalance(c, b);
              const url = explorerTxUrl(network.explorer_tx_url, c.funding_tx);
              const tx = <span className="num">{shortHex(c.funding_tx)}</span>;
              return (
                <li key={c.channel_id} data-testid={`channel-${c.from}-${c.to}`}>
                  {c.from} → {c.to}, {bal.owner}: <span className="num">{formatCkb(bal.shannons)}</span> CKB{' · '}
                  {url ? (
                    <a data-testid="funding-link" href={url} target="_blank" rel="noreferrer">funding tx {tx}</a>
                  ) : (
                    <span data-testid="funding-link">funding tx {tx}</span>
                  )}
                </li>
              );
            })}
          </ul>
          <p data-testid="hub-peers">
            Hub peers: <span className="num">{network.hub_peers.map((p) => shortHex(p)).join(', ') || '—'}</span>
          </p>
        </>
      )}
    </section>
  );
}
