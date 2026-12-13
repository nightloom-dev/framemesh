import { useJobSession } from '../session.tsx';
import './inspector.css';

export function Inspector() {
  const { view } = useJobSession();
  return (
    <section className="panel area-inspector inspector" data-testid="inspector" data-status={view.status ?? ''}>
      <h2>Inspector</h2>
    </section>
  );
}
