import { formatCkb, workerLabel } from '../format.ts';
import { useJobSession } from '../session.tsx';
import { RoguePanel } from './RoguePanel.tsx';
import { Status } from './Status.tsx';
import { workerRows } from './workers.ts';
import './workers.css';

const TONE = { works: 'active', idle: 'neutral', cut: 'danger' } as const;

/** Вкладка Workers: W1…W3 из событий сессии; в Live ниже Chaos test, в записи — строка про тестнет. */
export function Workers() {
  const { view, mode } = useJobSession();
  return (
    <section className="workers" data-testid="workers">
      <table className="table num">
        <thead>
          <tr><th>Worker</th><th className="r">Frames</th><th className="r">Earned, CKB</th></tr>
        </thead>
        <tbody>
          {workerRows(view).map((w) => (
            <tr key={w.id} data-testid={`worker-${w.id}`} data-state={w.state}>
              <th scope="row">
                <Status value={workerLabel(w.id)} tone={TONE[w.state]} />
                <span className="muted small">{w.text}</span>
              </th>
              <td className="r">{w.frames}</td>
              <td className="r">{w.earned === null ? '—' : formatCkb(w.earned)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {mode === 'live' ? <RoguePanel /> : <p className="muted">Attacks on a worker run only on the testnet, not in a recording.</p>}
      <a className="button wide" href="/network">Channels and nodes · Fleet &amp; Network</a>
    </section>
  );
}
