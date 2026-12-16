import { useNetwork } from '../network.tsx';
import { StandOffline } from './StandOffline.tsx';
import './overview.css';

export function Overview() {
  const { down } = useNetwork();
  return (
    <main className="page page-overview" data-testid="page-overview">
      <h1>Overview</h1>
      {down ? <StandOffline /> : <p className="actions"><a className="button" href="/app/new">New render</a></p>}
    </main>
  );
}
