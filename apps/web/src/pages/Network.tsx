import { DEFAULT_PRICE_PER_FRAME } from '@framemesh/protocol';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, shortHex } from '../format.ts';
import { useNetwork } from '../network.tsx';
import { TopologyBar } from '../ui/TopologyBar.tsx';
import { workerRows } from '../ui/topology.ts';
import { StandOffline } from './StandOffline.tsx';
import './network.css';

/** Fleet & Network (SPEC §6): the worker table, with the channel diagram below it as the screen's main element. */
export function Network() {
  const { network, down } = useNetwork();
  return (
    <main className="page page-network" data-testid="page-network">
      <h1>Fleet &amp; Network</h1>
      {network && (
        <p className="muted intro" data-testid="network-kind">
          <span className="num">{formatCkb(DEFAULT_PRICE_PER_FRAME)}</span> CKB per frame to the worker
          {' · '}{network.simulated ? 'Simulated network' : 'Pudge testnet'}
        </p>
      )}
      {!network ? (
        down ? <StandOffline /> : <p className="muted">Waiting for network info…</p>
      ) : (
        <>
          <div className="table-scroll">
            <table className="table workers" data-testid="workers-table">
              <thead><tr><th>Worker</th><th>Status</th><th className="r">Channel, CKB</th><th className="r">Its side, CKB</th><th>Funding tx</th></tr></thead>
              <tbody>
                {workerRows(network).map((r) => {
                  const url = r.channel && explorerTxUrl(network.explorer_tx_url, r.channel.funding_tx);
                  const tx = r.channel && <code>{shortHex(r.channel.funding_tx)}</code>;
                  return (
                    <tr key={r.id} data-testid={`worker-${r.id}`}>
                      <th scope="row">{r.label} {r.nodeId && <code className="muted" title={r.nodeId}>{shortHex(r.nodeId)}</code>}</th>
                      <td className={r.ready ? undefined : 'muted'}>{r.ready ? 'Online' : 'Channel not ready'}</td>
                      <td className="r num">{r.channel ? formatCkb(r.channel.capacity) : '—'}</td>
                      <td className="r num">{r.balance === null ? '—' : formatCkb(r.balance)}</td>
                      <td>{url ? <a href={url} target="_blank" rel="noreferrer">{tx}</a> : tx ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <TopologyBar network={network} />
        </>
      )}
    </main>
  );
}
