import { type NetworkInfo, type NodeRole, type WorkerId } from '@framemesh/protocol';
import { channelBalance } from './channel.ts';
import { hubFeePercent, ROLE_INFO, ROLES } from './topology.ts';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, formatCkbShort, shortHex, workerLabel } from '../format.ts';
import { replayHref } from '../routes.ts';
import type { Balances } from '../state/job.ts';
import { Status } from './Status.tsx';
import './topology-bar.css';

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
  if (!network) {
    return (
      <section className="panel topology-bar" data-testid="topology-bar" data-status={status ?? ''}>
        {down ? (
          <p>Coordinator is unreachable. Retrying… <a href={replayHref()}>Watch the recorded run</a></p>
        ) : (
          <p className="muted">Waiting for network info…</p>
        )}
      </section>
    );
  }
  const peers = network.hub_peers;
  return (
    <div className="topology-bar" data-testid="topology-bar" data-status={status ?? ''}>
      <section>
        <h2>Nodes</h2>
        <div className="table-scroll">
          <table className="table nodes">
            <thead>
              <tr><th>Role</th><th>What it does</th><th>Node id</th>{b && <th className="r">Balance, CKB</th>}</tr>
            </thead>
            <tbody>
              {ROLES.map((role) => {
                const n = network.nodes.find((x) => x.role === role);
                return (
                  <tr key={role} data-testid={`node-${role}`} data-cut={cut.has(role) ? 'true' : undefined}>
                    <th scope="row" data-label="Role">{roleLabel(role)}{ROLE_INFO[role].simulated && <span className="badge simulated">Simulated</span>}</th>
                    <td data-label="What it does">{ROLE_INFO[role].does}</td>
                    <td className="num" data-label="Node id" title={n?.node_id}>{n ? shortHex(n.node_id) : '—'}</td>
                    {b && <td className="r" data-label="Balance, CKB">{role === 'hub' ? CKB(b.hub) : '—'}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h2>Channels</h2>
        <div className="table-scroll">
          <table className="table channels">
            <thead>
              <tr><th>Channel</th><th className="r">Capacity, CKB</th><th className="r">Balance, CKB</th><th className="r">Hub fee</th><th>Funding tx</th><th>State</th></tr>
            </thead>
            <tbody>
              {network.channels.map((c) => {
                const bal = channelBalance(c, b);
                const url = explorerTxUrl(network.explorer_tx_url, c.funding_tx);
                const tx = <span className="num">{shortHex(c.funding_tx)}</span>;
                return (
                  <tr key={c.channel_id} data-testid={`channel-${c.from}-${c.to}`}>
                    <th scope="row" data-label="Channel">{roleLabel(c.from)} → {roleLabel(c.to)}</th>
                    <td className="r" data-label="Capacity, CKB">{CKB(c.capacity)}</td>
                    <td className="r" data-label="Balance, CKB"><span className="muted">{bal.owner}</span> {CKB(bal.shannons)}</td>
                    <td className="r num" data-label="Hub fee">{hubFeePercent(c) ?? '—'}</td>
                    <td data-label="Funding tx">
                      {url ? (
                        <a data-testid="funding-link" href={url} target="_blank" rel="noreferrer">{tx}</a>
                      ) : (
                        <span data-testid="funding-link">{tx}</span>
                      )}
                    </td>
                    <td data-label="State"><Status value={c.ready ? 'Ready' : 'Not ready'} tone={c.ready ? 'ok' : 'warn'} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section data-testid="hub-peers">
        <div className="section-head">
          <h2>Hub peers</h2>
          {peers.length > 0 && <span className="num">{peers.length} {peers.length === 1 ? 'peer' : 'peers'}</span>}
        </div>
        {peers.length === 0 ? (
          <p className="muted">No peers reported.</p>
        ) : (
          <ul className="row-list peers">{peers.map((p) => <li key={p} className="num">{p}</li>)}</ul>
        )}
      </section>
    </div>
  );
}
