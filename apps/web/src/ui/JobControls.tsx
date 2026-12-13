import { useJobSession } from '../session.tsx';
import './job-controls.css';

export function JobControls() {
  const { view } = useJobSession();
  return (
    <section className="panel area-job-controls job-controls" data-testid="job-controls" data-status={view.status ?? ''}>
      <h2>Job</h2>
    </section>
  );
}
