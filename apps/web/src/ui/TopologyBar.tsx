import { WORKER_IDS, type NetworkInfo, type NodeRole, type WorkerId } from '@framemesh/protocol';
import { channelBalance } from './channel.ts';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, shortHex } from '../format.ts';
import { replayHref } from '../routes.ts';
import type { Balances } from '../state/job.ts';
import './topology-bar.css';

const ROLES: NodeRole[] = ['artist', 'hub', ...WORKER_IDS];

export interface TopologyBarProps {
  network: NetworkInfo | null;
  /** /api/network недоступен */
  down: boolean;
  /** балансы джоба; null — берутся из сети */
  balances: Balances | null;
  /** воркеры, отрезанные Circuit Breaker */
  cut: readonly WorkerId[];
  /** статус джоба для `data-status`; страница без джоба не передаёт */
  status?: string | null;
}

export function TopologyBar({ network, down, balances: b, cut: cutWorkers, status }: TopologyBarProps) {
  const cut = new Set<string>(cutWorkers);
  return (
    <section className="panel area-topology-bar topology-bar" data-testid="topology-bar" data-status={status ?? ''}>
      <h2>Topology</h2>
      {!network ? (
        down ? (
          <p>Coordinator is unreachable. Retrying… <a href={replayHref()}>Watch the recorded run</a></p>
        ) : (
          <p className="muted">Waiting for network info…</p>
        )
      ) : (
        <>
          <ul className="nodes">
            {ROLES.map((role) => {
              const n = network.nodes.find((x) => x.role === role);
              return (
                <li key={role} className="node" data-testid={`node-${role}`} data-cut={cut.has(role) ? 'true' : undefined}>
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
                  <span>{c.from} → {c.to}</span>
                  <span>{bal.owner}: <span className="num">{formatCkb(bal.shannons)}</span> CKB</span>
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
