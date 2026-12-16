import { useNetwork } from '../network.tsx';
import { TopologyBar } from '../ui/TopologyBar.tsx';
import { StandOffline } from './StandOffline.tsx';
import './network.css';

export function Network() {
  const { network, down } = useNetwork();
  return (
    <main className="page page-network" data-testid="page-network">
      <h1>Network</h1>
      {network && (
        <span className="badge" data-testid="network-kind">{network.simulated ? 'Simulated network' : 'CKB Pudge Testnet'}</span>
      )}
      <p>
        Five <code>fnn</code> nodes. A payment always goes Artist → Hub → Worker; the Hub takes its fee
        from the protocol while forwarding.
      </p>
      {down && !network ? <StandOffline /> : <TopologyBar network={network} down={down} balances={null} cut={[]} />}
    </main>
  );
}
