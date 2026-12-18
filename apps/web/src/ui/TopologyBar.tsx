import type { NetworkChannel, NetworkInfo, NodeRole } from '@framemesh/protocol';
import { channelBalance } from './channel.ts';
import { hubFeePercent, ROLE_INFO } from './topology.ts';
import { explorerTxUrl } from '../api.ts';
import { formatCkb, formatCkbShort, shortHex, workerLabel } from '../format.ts';
import { WORKER_IDS } from '@framemesh/protocol';
import './topology-bar.css';

const roleLabel = (r: NodeRole) => (r === 'artist' || r === 'hub' ? r[0]!.toUpperCase() + r.slice(1) : workerLabel(r));
export const CKB = (s: number) => <span className="num" title={`${formatCkb(s)} CKB`}>{formatCkbShort(s)}</span>;

function Node({ network, role, side }: { network: NetworkInfo; role: NodeRole; side?: { owner: string; shannons: number } }) {
  const id = network.nodes.find((x) => x.role === role)?.node_id;
  return (
    <div className="node" data-testid={`node-${role}`}>
      <b>{roleLabel(role)}</b>
      {ROLE_INFO[role].simulated && <span className="badge simulated">Simulated</span>}
      <span className="num id" title={id}>{id ? shortHex(id) : '—'}</span>
      {side && <span>{CKB(side.shannons)} CKB <span className="muted">on its side</span></span>}
    </div>
  );
}

function Edge({ network, c }: { network: NetworkInfo; c: NetworkChannel }) {
  const url = explorerTxUrl(network.explorer_tx_url, c.funding_tx);
  const tx = <span className="num">{shortHex(c.funding_tx)}</span>;
  const fee = hubFeePercent(c);
  return (
    <div className="edge" data-testid={`channel-${c.from}-${c.to}`} data-ready={c.ready}>
      <span>{CKB(c.capacity)} CKB{fee && <span className="muted"> · fee {fee}</span>}</span>
      <span>
        <span className="muted">funding </span>
        {url ? <a data-testid="funding-link" href={url} target="_blank" rel="noreferrer">{tx}</a> : <span data-testid="funding-link">{tx}</span>}
      </span>
    </div>
  );
}

/** Схема каналов: Artist → Hub → W1…W3 и пиры Hub. До 600 px колонки становятся списком строк. */
export function TopologyBar({ network }: { network: NetworkInfo }) {
  const chan = (from: NodeRole, to: NodeRole) => network.channels.find((c) => c.from === from && c.to === to);
  const ah = chan('artist', 'hub');
  const peers = network.hub_peers;
  return (
    <div className="topology-bar" data-testid="topology-bar">
      <div className="trunk">
        <Node network={network} role="artist" side={ah && channelBalance(ah, null)} />
        {ah ? <Edge network={network} c={ah} /> : <div className="edge none muted">no channel</div>}
        <Node network={network} role="hub" />
      </div>
      <div className="leaves">
        {WORKER_IDS.map((w) => {
          const c = chan('hub', w);
          return (
            <div className="leaf" key={w}>
              {c ? <Edge network={network} c={c} /> : <div className="edge none muted">no channel</div>}
              <Node network={network} role={w} side={c && channelBalance(c, null)} />
            </div>
          );
        })}
      </div>
      <div className="peers-box" data-testid="hub-peers">
        <b>Hub peers</b>
        {peers.length === 0 ? (
          <p className="muted">No peers reported.</p>
        ) : (
          <ul className="row-list peers">{peers.map((p) => {
            const ours = network.nodes.find((n) => n.node_id === p);
            return <li key={p} className="num" title={p}>{shortHex(p)} <span className="muted">{ours ? roleLabel(ours.role) : 'Hub peer'}</span></li>;
          })}</ul>
        )}
      </div>
    </div>
  );
}
