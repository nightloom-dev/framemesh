import { useJobSession } from '../session.tsx';
import './cb-banner.css';

export function CbBanner() {
  const { view } = useJobSession();
  return (
    <section className="panel area-cb-banner cb-banner" data-testid="cb-banner" data-status={view.status ?? ''}>
      <h2>Circuit breaker</h2>
    </section>
  );
}
