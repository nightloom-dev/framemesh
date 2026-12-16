import { useNetwork } from '../network.tsx';
import { TopologyBar } from '../ui/TopologyBar.tsx';
import './network.css';

export function Network() {
  const { network, down } = useNetwork();
  return (
    <main className="page page-network" data-testid="page-network">
      <h1>Network</h1>
      <TopologyBar network={network} down={down} balances={null} cut={[]} />
    </main>
  );
}
