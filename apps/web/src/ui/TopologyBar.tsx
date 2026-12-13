import { useJobSession } from '../session.tsx';
import './topology-bar.css';

export function TopologyBar() {
  const { view } = useJobSession();
  return (
    <section className="panel area-topology-bar topology-bar" data-testid="topology-bar" data-status={view.status ?? ''}>
      <h2>Topology</h2>
    </section>
  );
}
