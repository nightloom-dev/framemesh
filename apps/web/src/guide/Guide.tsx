import { useEffect, useState } from 'react';
import { summarizeMetrics, type MetricsSummary } from '@framemesh/protocol';
import { formatCkb } from '../format.ts';
import './guide.css';
import { ADDON_LIMITS, addonSteps, loadDefaultMetrics, parseSteps, stageCells, STEPS_KEY, toggleStep } from './guide.ts';

// SPEC §9.2: шаги и ссылка в Studio.
const STEPS: { text: string; href: string }[] = [
  { text: 'Start a render and watch the frames decrypt by preimage.', href: '/app/new' },
  { text: 'Press "Inject Rogue Worker" and see the Circuit Breaker trip.', href: '/app/new' },
  { text: 'Pause: the unspent remainder stays in the channel.', href: '/app/new' },
  { text: 'Inspector: SHA-256(preimage) = payment_hash, and the channel balances.', href: '/app/new' },
  { text: 'Anchor: a fresh transaction appears in Pudge Explorer.', href: '/app/new' },
];

// SPEC §11, дословно по смыслу.
const REAL_VS_SIMULATED: [string, string, string][] = [
  ['5 fnn v0.10.1 nodes, channels, multihop, 5% Hub fee', 'Real, Pudge Testnet', 'Funding txs in Explorer; Hub peers with a public node'],
  ['Blender Cycles render', 'Real', 'Rendered during the demo: 3 blender -b processes on the server, CPU'],
  ['AES-256-GCM, SHA-256(preimage), decryption', 'Real', "WebCrypto in the judge's browser; the authoritative verdict is the same code on the server"],
  ['Verifier, Circuit Breaker, 3 attacks', 'Real', 'A button turns the attack on: W2 starts cheating on command'],
  ['Worker Stake Cell, Reputation Cell', 'Real, Pudge Testnet', 'The coordinator signs reputation, not the worker; no slashing'],
  ['Blender Add-on', 'Real', 'Decryption and verification are done for it by the server'],
  ['Artist side', 'Simulated', "Artist node and artist-agent on our VPS; the judge's wallet does not pay"],
  ['Workers', 'Simulated', '3 of our containers on one VPS; in production, other people\'s machines'],
  ['Channel rebalance', 'Service', 'Workers return CKB to the artist so the demo does not stall'],
  ['Money', 'Testnet', 'Test CKB with no monetary value'],
  ['Replay', 'Recording', 'A real past run; re-verified, no payments while watching'],
];

const STAGES = [
  ['Render', 'render_ms'],
  ['Encrypt', 'encrypt_ms'],
  ['Payment', 'payment_ms'],
  ['Verify', 'verify_ms'],
] as const;

type Metrics = { state: 'loading' } | { state: 'none' } | { state: 'error'; message: string } | { state: 'ok'; run: string; s: MetricsSummary };

export function Guide() {
  const [steps, setSteps] = useState(() => parseSteps(localStorage.getItem(STEPS_KEY)));
  const [m, setM] = useState<Metrics>({ state: 'loading' });

  useEffect(() => {
    loadDefaultMetrics().then(
      (r) => setM(r ? { state: 'ok', run: r.run, s: summarizeMetrics(r.rows) } : { state: 'none' }),
      (e: unknown) => setM({ state: 'error', message: e instanceof Error ? e.message : String(e) }),
    );
  }, []);

  const toggle = (i: number) => {
    const next = toggleStep(steps, i);
    setSteps(next);
    localStorage.setItem(STEPS_KEY, JSON.stringify(next));
  };

  return (
    <main className="page guide" data-testid="guide">
      <h1>Guide</h1>

      <section>
        <h2>Judges&apos; 2-Minute Test</h2>
        <ol className="steps">
          {STEPS.map((st, i) => (
            <li key={i} data-testid={`guide-step-${i + 1}`}>
              <label>
                <input type="checkbox" checked={steps[i]} onChange={() => toggle(i)} /> <span>{st.text}</span>
              </label>{' '}
              <a href={st.href}>Open Studio</a>
            </li>
          ))}
        </ol>
        <p>
          <a href="/framemesh_addon.py" download data-testid="addon-link">Download Add-on</a>
        </p>
        <div data-testid="addon-steps">
          <h3>Render from Blender</h3>
          <ol className="steps">
            {addonSteps(window.location.origin).map((t) => <li key={t}>{t}</li>)}
          </ol>
          <p>{ADDON_LIMITS}</p>
        </div>
      </section>

      <section>
        <h2>Real vs Simulated</h2>
        <table data-testid="real-vs-simulated">
          <thead><tr><th>Component</th><th>Status</th><th>Notes</th></tr></thead>
          <tbody>
            {REAL_VS_SIMULATED.map((r) => <tr key={r[0]}>{r.map((c) => <td key={c}>{c}</td>)}</tr>)}
          </tbody>
        </table>
      </section>

      <section>
        <h2>Metrics</h2>
        {m.state === 'ok' && <p data-testid="metrics-run">Recorded run: <span className="num">{m.run}</span></p>}
        <table data-testid="metrics-table">
          <thead><tr><th>Stage</th><th>p50, ms</th><th>p95, ms</th></tr></thead>
          <tbody>
            {m.state === 'ok' ? (
              <>
                {STAGES.map(([label, f]) => (
                  <tr key={f}><td>{label}</td>{stageCells(m.s[f]).map((v, j) => <td key={j} className="num">{v}</td>)}</tr>
                ))}
                <tr><td>Success rate</td><td colSpan={2} className="num">{(m.s.success_rate * 100).toFixed(1)}% ({m.s.passed}/{m.s.frames})</td></tr>
                <tr><td>Frames</td><td colSpan={2} className="num">{m.s.frames}</td></tr>
                <tr><td>Fees total, CKB</td><td colSpan={2} className="num">{formatCkb(m.s.fee_total)}</td></tr>
              </>
            ) : (
              <tr><td colSpan={3}>{m.state === 'loading' ? 'Loading…' : m.state === 'none' ? 'No recorded run yet' : `Metrics unavailable: ${m.message}`}</td></tr>
            )}
          </tbody>
        </table>
      </section>
    </main>
  );
}
