import { useJobSession } from '../session.tsx';
import './job-output.css';

export function JobOutput() {
  const { view } = useJobSession();
  return (
    <section className="panel area-job-output job-output" data-testid="job-output" data-status={view.status ?? ''}>
      <h2>Output</h2>
    </section>
  );
}
