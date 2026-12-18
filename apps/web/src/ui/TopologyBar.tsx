import { WORKER_IDS, type NetworkInfo, type NodeRole } from '@framemesh/protocol';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, shortHex, workerLabel } from '../format.ts';
import { hubFee, ROLE_INFO } from './topology.ts';
import './topology-bar.css';

const roleLabel = (r: NodeRole) => (r === 'artist' ? 'You' : r === 'hub' ? 'Hub' : workerLabel(r));

const nodeId = (network: NetworkInfo, role: NodeRole) => network.nodes.find((x) => x.role === role)?.node_id;

function Id({ id }: { id: string | undefined }) {
  return <code className="muted" title={id}>{id ? shortHex(id) : '—'}</code>;
}

/**
 * Channel diagram (SPEC §9): three nodes (You, Hub, Workers) and the lines between them.
 * Line: solid means the channel is ready, dashed not ready, dotted no channel. The You→Hub channel capacity and
 * funding tx go above and below the line; worker amounts are in the table above the diagram (each value once on screen).
 * ponytail: no payment dot moving along the line, since this page has no payment events; static diagram.
 */
export function TopologyBar({ network }: { network: NetworkInfo }) {
  const ah = network.channels.find((c) => c.from === 'artist' && c.to === 'hub');
  const hw = network.channels.filter((c) => c.from === 'hub');
  const url = ah && explorerTxUrl(network.explorer_tx_url, ah.funding_tx);
  const tx = ah && <code>{shortHex(ah.funding_tx)}</code>;
  const fee = hubFee(network);
  const peers = network.hub_peers;
  return (
    <section className="topology-bar" data-testid="topology-bar" aria-label="Channels">
      <div className="scheme">
        <div className="node inset" data-testid="node-artist">
          <b>You</b>
          {ROLE_INFO.artist.simulated && <span className="muted">Simulated</span>}
          <Id id={nodeId(network, 'artist')} />
        </div>
        {ah ? (
          <div className="link" data-testid="channel-artist-hub" data-ready={ah.ready}>
            <span><span className="num">{formatCkb(ah.capacity)}</span> CKB</span>
            <i className="wire" />
            <span>{url ? <a data-testid="funding-link" href={url} target="_blank" rel="noreferrer">{tx}</a> : <span data-testid="funding-link">{tx}</span>}</span>
          </div>
        ) : (
          <div className="link none"><span className="muted">No channel</span><i className="wire" /><span /></div>
        )}
        <div className="node inset" data-testid="node-hub">
          <b>Hub</b>
          <Id id={nodeId(network, 'hub')} />
        </div>
        <div className={hw.length ? 'link' : 'link none'} data-testid="channel-hub-workers" data-ready={hw.length > 0 && hw.every((c) => c.ready)}>
          <span className="muted">{fee ? `Hub fee ${fee}` : 'No channels'}</span>
          <i className="wire" />
          <span />
        </div>
        <div className="node inset">
          <b>Workers</b>
          {ROLE_INFO.w1.simulated && <span className="muted">Simulated</span>}
          {WORKER_IDS.map((w) => (
            <span key={w} className="worker" data-testid={`node-${w}`}>{roleLabel(w)} <Id id={nodeId(network, w)} /></span>
          ))}
        </div>
      </div>
      <div className="peers" data-testid="hub-peers">
        <h2>Hub peers</h2>
        {peers.length === 0 ? (
          <p className="muted">No peers reported.</p>
        ) : (
          <table className="table">
            <tbody>
              {peers.map((p) => {
                const ours = network.nodes.find((n) => n.node_id === p);
                return <tr key={p}><td><code title={p}>{shortHex(p)}</code></td><td className="r muted">{ours ? roleLabel(ours.role) : 'Hub peer'}</td></tr>;
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
