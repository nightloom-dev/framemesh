import { useEffect, useState } from 'react';
import type { RogueMode } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { useJobSession } from '../session.tsx';
import { isFinished } from './controls.ts';
import { activeMode, arm, postRogue, ROGUE_OPTIONS, ROGUE_UNAVAILABLE, type Armed } from './rogue.ts';
import './rogue-panel.css';

export function RoguePanel() {
  const { view, networkDown } = useJobSession();
  const [armed, setArmed] = useState<Armed | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const active = activeMode(armed, view.breakers);

  // CB на W2 сбросил режим на сервере — забываем его и здесь, чтобы он не «ожил» в следующем джобе.
  useEffect(() => {
    if (armed && !active) setArmed(null);
  }, [armed, active]);

  // Клик всегда включает выбранный режим: повторный запрос безвреден, а «выключение» по догадке о состоянии
  // сервера однажды уже отправляло mode: null вместо атаки.
  async function pick(m: RogueMode) {
    try {
      await postRogue(m);
      setArmed(arm(m, view.breakers));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      if (isNotFound(e)) setUnavailable(true);
    }
  }

  return (
    <section className="panel rogue-panel" data-testid="rogue-panel" data-status={view.status ?? ''}>
      <h2>Inject Rogue Worker</h2>
      <p className="rogue-lead"><strong>Demo controls.</strong> Make worker W2 cheat to see the circuit breaker.</p>
      {isFinished(view.status) ? (
        <p>The render has finished. Start a new render to try an attack.</p>
      ) : (
      <div className="rogue-buttons">
        {ROGUE_OPTIONS.map(({ mode, label }) => (
          <button
            key={mode}
            type="button"
            data-testid={`rogue-${mode}`}
            aria-pressed={active === mode}
            disabled={unavailable || networkDown}
            title={networkDown ? 'Coordinator is unreachable' : unavailable ? 'Not available on this stand' : `Make W2 misbehave: ${label}`}
            onClick={() => void pick(mode)}
          >
            {label}
          </button>
        ))}
      </div>
      )}
      {unavailable && <p className="rogue-error" data-testid="rogue-unavailable">{ROGUE_UNAVAILABLE}</p>}
      {err && !unavailable && <p className="rogue-error" role="alert">{err}</p>}
    </section>
  );
}
