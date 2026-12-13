import { useJobSession } from '../session.tsx';
import './timeline.css';

export function Timeline() {
  const { view } = useJobSession();
  return (
    <section className="panel area-timeline timeline" data-testid="timeline" data-status={view.status ?? ''}>
      <h2>Timeline</h2>
    </section>
  );
}
