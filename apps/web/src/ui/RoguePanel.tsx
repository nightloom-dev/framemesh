import { useEffect, useState } from 'react';
import type { RogueMode } from '@framemesh/protocol';
import { isNotFound } from '../api.ts';
import { useJobSession } from '../session.tsx';
import { isFinished } from './controls.ts';
import { activeMode, arm, chaosNote, postRogue, ROGUE_OPTIONS, ROGUE_UNAVAILABLE, type Armed } from './rogue.ts';
import './rogue-panel.css';

/** Chaos test (Live only, mounted by Workers): pick a W2 mode and arm it for the next frame. */
export function RoguePanel() {
  const { view, networkDown } = useJobSession();
  const [armed, setArmed] = useState<Armed | null>(null);
  const [picked, setPicked] = useState<RogueMode>(ROGUE_OPTIONS[0]!.mode);
  const [unavailable, setUnavailable] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const active = activeMode(armed, view.breakers);
  const finished = isFinished(view.status);

  // A CB on W2 reset the mode on the server; forget it here too so it doesn't come back in the next job.
  useEffect(() => {
    if (armed && !active) setArmed(null);
  }, [armed, active]);

  // Arms the selected mode: a repeated request is harmless, whereas "disarming" based on a guess about the server
  // state once sent mode: null instead of the attack.
  async function inject() {
    try {
      await postRogue(picked);
      setArmed(arm(picked, view.breakers));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      if (isNotFound(e)) setUnavailable(true);
    }
  }

  const off = unavailable || networkDown || finished;
  return (
    <section className="rogue-panel" data-testid="rogue-panel" data-status={view.status ?? ''}>
      <header>
        <h3>Chaos test</h3>
        <span className="muted">targets W2</span>
      </header>
      <fieldset disabled={off || active !== null}>
        <legend>What W2 does on its next frame</legend>
        {ROGUE_OPTIONS.map(({ mode, label, hint }) => (
          <label key={mode}>
            <input type="radio" name="attack" data-testid={`rogue-${mode}`} checked={(active ?? picked) === mode} onChange={() => setPicked(mode)} />
            <span>{label}<small className="muted">{hint}</small></span>
          </label>
        ))}
      </fieldset>
      <button type="button" className="raised" data-testid="rogue-inject" disabled={off || active === picked} title={networkDown ? 'Coordinator is unreachable' : undefined} onClick={() => void inject()}>
        Inject on W2's next frame
      </button>
      <p className="muted" role="status" data-testid="rogue-note">
        {finished ? 'The render has finished. Start a new render to try an attack.' : unavailable ? '' : chaosNote(active, null)}
      </p>
      {err && !unavailable && <p className="rogue-error" role="alert" data-testid="rogue-error">{err}</p>}
      {unavailable && <p className="rogue-error" role="alert" data-testid="rogue-unavailable">{ROGUE_UNAVAILABLE}</p>}
    </section>
  );
}
