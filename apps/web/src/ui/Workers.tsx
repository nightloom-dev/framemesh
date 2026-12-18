import type { WorkerId } from '@framemesh/protocol';
import { formatCkb, workerLabel } from '../format.ts';
import { barColor } from '../light/color.ts';
import { light, useLightVersion } from '../light/index.ts';
import { useJobSession } from '../session.tsx';
import { useCheckVersion } from '../verify/index.ts';
import { checkStore } from '../verify/store.ts';
import { slots, type Slot } from './frames.ts';
import { RoguePanel } from './RoguePanel.tsx';
import { workerRows } from './workers.ts';
import './workers.css';

/** Worker dots, one per frame: verified in the frame's color, rejected in the error color, in progress in gray; a cut-off worker's colors fade. */
function Dots({ w, all, cut }: { w: WorkerId; all: Slot[]; cut: boolean }) {
  return (
    <span className="dots" aria-hidden="true">
      {all.map((s) => {
        const state = s.attempt?.worker === w ? s.state : s.past.some((p) => p.worker === w) ? 'failed' : 'none';
        const fc = state === 'verified' && !cut ? light.get(s.k) : undefined;
        return <i key={s.k} data-state={state} style={fc && { backgroundColor: barColor(fc) }} />;
      })}
    </span>
  );
}

/** Workers tab: one row per worker with name, current activity, its frames as dots, frame count and earnings. */
export function Workers() {
  const { view, mode, totalFrames } = useJobSession();
  useCheckVersion();
  useLightVersion();
  const rows = workerRows(view);
  const all = slots(view.frames, totalFrames ?? Object.keys(view.frames).length, (h) => checkStore.get(h));
  return (
    <section className="workers" data-testid="workers">
      <table className="table num" data-testid="worker-matrix">
        <thead>
          <tr><th>Worker</th><th className="r">Frames</th><th className="r">Earned, CKB</th></tr>
        </thead>
        <tbody>
          {rows.map((w) => (
            <tr key={w.id} data-testid={`worker-${w.id}`} data-state={w.state}>
              <th scope="row">
                <span>{workerLabel(w.id)} <span className="muted">{w.text}</span></span>
                <Dots w={w.id} all={all} cut={w.state === 'cut'} />
              </th>
              <td className="r">{w.frames || ''}</td>
              <td className="r">{w.earned ? formatCkb(w.earned) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {mode === 'live' ? <RoguePanel /> : <p className="muted">Attacks on a worker run only on the testnet, not in a recording.</p>}
      <a className="button raised" href="/network">Fleet &amp; Network</a>
    </section>
  );
}
