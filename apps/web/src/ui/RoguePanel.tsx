import { useJobSession } from '../session.tsx';
import './rogue-panel.css';

export function RoguePanel() {
  const { view } = useJobSession();
  return (
    <section className="panel area-rogue-panel rogue-panel" data-testid="rogue-panel" data-status={view.status ?? ''}>
      <h2>Inject Rogue Worker</h2>
    </section>
  );
}
