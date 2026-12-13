import { useState } from 'react';
import type { RogueMode } from '@framemesh/protocol';
import { useJobSession } from '../session.tsx';
import { ROGUE_MODES, rogueRequest } from './rogue.ts';
import './rogue-panel.css';

export function RoguePanel() {
  const { mode: sessionMode, view } = useJobSession();
  const [active, setActive] = useState<RogueMode | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const replay = sessionMode === 'replay';

  async function pick(m: RogueMode) {
    const next = active === m ? null : m;
    const { url, init } = rogueRequest(next);
    try {
      const r = await fetch(url, init);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setActive(next);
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
      {err && <p className="rogue-error" role="alert">{err}</p>}
    </section>
  );
}
