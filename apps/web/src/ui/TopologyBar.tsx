import { WORKER_IDS, type NetworkInfo, type NodeRole, type WorkerId } from '@framemesh/protocol';
import { channelBalance } from './channel.ts';
import { hubFeePercent, ROLE_INFO } from './topology.ts';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, formatCkbShort, shortHex, workerLabel } from '../format.ts';
import { replayHref } from '../routes.ts';
import type { Balances } from '../state/job.ts';
import './topology-bar.css';

const ROLES: NodeRole[] = ['artist', 'hub', ...WORKER_IDS];
const roleLabel = (r: NodeRole) => (r === 'artist' || r === 'hub' ? r[0]!.toUpperCase() + r.slice(1) : workerLabel(r));
const CKB = (s: number) => <span className="num" title={`${formatCkb(s)} CKB`}>{formatCkbShort(s)}</span>;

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
          <h3>Nodes</h3>
          <div className="table-scroll">
            <table className="nodes">
              <thead>
                <tr><th>Role</th><th>What it does</th><th>Node id</th>{b && <th>Balance, CKB</th>}</tr>
              </thead>
              <tbody>
                {ROLES.map((role) => {
                  const n = network.nodes.find((x) => x.role === role);
                  return (
                    <tr key={role} data-testid={`node-${role}`} data-cut={cut.has(role) ? 'true' : undefined}>
                      <th scope="row">{roleLabel(role)}{ROLE_INFO[role].simulated && <span className="badge simulated"> Simulated</span>}</th>
                      <td>{ROLE_INFO[role].does}</td>
                      <td className="num" title={n?.node_id}>{n ? shortHex(n.node_id) : '—'}</td>
                      {b && <td>{role === 'hub' ? CKB(b.hub) : '—'}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <h3>Channels</h3>
          <div className="table-scroll">
            <table className="channels">
              <thead>
                <tr><th>Channel</th><th>Capacity, CKB</th><th>Balance, CKB</th><th>Hub fee</th><th>Funding tx</th><th>Ready</th></tr>
              </thead>
              <tbody>
                {network.channels.map((c) => {
                  const bal = channelBalance(c, b);
                  const url = explorerTxUrl(network.explorer_tx_url, c.funding_tx);
                  const tx = <span className="num">{shortHex(c.funding_tx)}</span>;
                  return (
                    <tr key={c.channel_id} data-testid={`channel-${c.from}-${c.to}`}>
                      <th scope="row">{roleLabel(c.from)} → {roleLabel(c.to)}</th>
                      <td>{CKB(c.capacity)}</td>
                      <td>{bal.owner}: {CKB(bal.shannons)}</td>
                      <td className="num">{hubFeePercent(c) ?? '—'}</td>
                      <td>
                        {url ? (
                          <a data-testid="funding-link" href={url} target="_blank" rel="noreferrer">{tx}</a>
                        ) : (
                          <span data-testid="funding-link">{tx}</span>
                        )}
                      </td>
                      <td>{c.ready ? 'Yes' : 'No'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div data-testid="hub-peers">
            <h3>Hub peers</h3>
            {network.hub_peers.length === 0 ? (
              <p className="muted">No peers reported</p>
            ) : (
              <details>
                <summary><span className="num">{network.hub_peers.length}</span> peer{network.hub_peers.length === 1 ? '' : 's'}</summary>
                <ul>{network.hub_peers.map((p) => <li key={p} className="num" title={p}>{p}</li>)}</ul>
              </details>
            )}
          </div>
        </>
      )}
    </section>
  );
}
