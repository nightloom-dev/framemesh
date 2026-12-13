import { useEffect, useState } from 'react';
import type { RogueMode } from '@framemesh/protocol';
import { useJobSession } from '../session.tsx';
import { activeMode, arm, ROGUE_MODES, rogueRequest, type Armed } from './rogue.ts';
import './rogue-panel.css';

export function RoguePanel() {
  const { mode: sessionMode, view } = useJobSession();
  const [armed, setArmed] = useState<Armed | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const active = activeMode(armed, view.breakers);
  const replay = sessionMode === 'replay';

  // CB на W2 сбросил режим на сервере — забываем его и здесь, чтобы он не «ожил» в следующем джобе.
  useEffect(() => {
    if (armed && !active) setArmed(null);
  }, [armed, active]);

  // Клик всегда включает выбранный режим: повторный запрос безвреден, а «выключение» по догадке о состоянии
  // сервера однажды уже отправляло mode: null вместо атаки.
  async function pick(m: RogueMode) {
    const { url, init } = rogueRequest(m);
    try {
      const r = await fetch(url, init);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setArmed(arm(m, view.breakers));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section className="panel area-rogue-panel rogue-panel" data-testid="rogue-panel" data-status={view.status ?? ''}>
      <h2>Inject Rogue Worker</h2>
      <div className="rogue-buttons">
        {ROGUE_MODES.map(({ mode, label }) => (
          <button
            key={mode}
            type="button"
            data-testid={`rogue-${mode}`}
            aria-pressed={active === mode}
            disabled={replay}
            title={replay ? 'Unavailable in Replay: the recording is fixed' : `Make W2 misbehave: ${label}`}
            onClick={() => void pick(mode)}
          >
            {label}
          </button>
        ))}
      </div>
      {replay && <p className="rogue-hint">Not available in Replay</p>}
      {err && <p className="rogue-error" role="alert">{err}</p>}
    </section>
  );
}
