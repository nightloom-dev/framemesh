import { useJobSession } from '../session.tsx';
import './scene-picker.css';

export function ScenePicker() {
  const { view } = useJobSession();
  return (
    <section className="panel area-scene-picker scene-picker" data-testid="scene-picker" data-status={view.status ?? ''}>
      <h2>Scene</h2>
    </section>
  );
}
