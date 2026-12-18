import { DEFAULT_PRICE_PER_FRAME } from '@framemesh/protocol';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, formatCkbShort, shortHex } from '../format.ts';
import { useNetwork } from '../network.tsx';
import { TopologyBar } from '../ui/TopologyBar.tsx';
import { Status } from '../ui/Status.tsx';
import { feeSplit, workerRows } from '../ui/topology.ts';
import { StandOffline } from './StandOffline.tsx';
import './network.css';

const CKB = (s: number) => <span className="num" title={`${formatCkb(s)} CKB`}>{formatCkbShort(s)}</span>;

export function Network() {
  const { network, down } = useNetwork();
  const split = network && feeSplit(network);
  return (
    <main className="page page-network" data-testid="page-network">
      <h1>Fleet &amp; Network</h1>
      {network && (
        <p className="muted intro" data-testid="network-kind">
          <span className="num">{formatCkb(DEFAULT_PRICE_PER_FRAME)}</span> CKB per frame
          {split && <> · {split.worker} to the worker, {split.hub} Hub fee inside the route</>}
          {' · '}{network.simulated ? 'Simulated network' : 'Pudge testnet'}
        </p>
      )}
      {!network ? (
        down ? <StandOffline /> : <p className="muted">Waiting for network info…</p>
      ) : (
        <>
          <section>
            <h2>Workers</h2>
            <div className="table-scroll">
              <table className="table workers" data-testid="workers-table">
                <thead><tr><th>Worker</th><th>Status</th><th className="r">Channel</th><th className="r">On its side</th><th>Funding tx</th></tr></thead>
                <tbody>
                  {workerRows(network).map((r) => {
                    const url = r.channel && explorerTxUrl(network.explorer_tx_url, r.channel.funding_tx);
                    const tx = r.channel && <span className="num">{shortHex(r.channel.funding_tx)}</span>;
                    return (
                      <tr key={r.id} data-testid={`worker-${r.id}`}>
                        <th scope="row"><span title={r.nodeId ?? undefined}>{r.label}</span> <span className="num muted">{r.nodeId ? shortHex(r.nodeId) : ''}</span></th>
                        <td><Status value={r.ready ? 'online' : 'channel not ready'} tone={r.ready ? 'ok' : 'warn'} /></td>
                        <td className="r">{r.channel ? CKB(r.channel.capacity) : '—'}</td>
                        <td className="r">{r.balance === null ? '—' : CKB(r.balance)}</td>
                        <td>{url ? <a href={url} target="_blank" rel="noreferrer">{tx}</a> : tx ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
          <section>
            <h2>Channels</h2>
            <p className="muted">Artist → Hub → Worker, one payment per frame.</p>
            <TopologyBar network={network} />
          </section>
        </>
      )}
    </main>
  );
}
