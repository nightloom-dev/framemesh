import { useState } from 'react';
import { formatCkb } from '../format.ts';
import { AddonInstall } from './AddonInstall.tsx';
import './guide.css';
import { JUDGE_STEPS, parseSteps, stageCells, STEPS_KEY, toggleStep } from './guide.ts';
import { metricsNote, useDefaultMetrics } from './metrics.ts';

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

/** Чеклист судьи с заголовком и счётчиком: общий для /guide и Overview, отметки — в localStorage (STEPS_KEY). */
export function JudgeSteps() {
  const [steps, setSteps] = useState(() => parseSteps(localStorage.getItem(STEPS_KEY)));
  const toggle = (i: number) => {
    const next = toggleStep(steps, i);
    setSteps(next);
    localStorage.setItem(STEPS_KEY, JSON.stringify(next));
  };
  return (
    <section className="judge-steps">
      <div className="section-head">
        <h2>Judges&apos; 2-Minute Test</h2>
        <span className="num">{steps.filter(Boolean).length} of {steps.length} done</span>
      </div>
      <ol>
        {JUDGE_STEPS.map((st, i) => (
          <li key={i} data-testid={`guide-step-${i + 1}`} data-done={steps[i] ? 'true' : undefined}>
            <label>
              <input type="checkbox" checked={steps[i]} onChange={() => toggle(i)} />
              <span>{st.text}</span>
            </label>
            <a href={st.href}>{st.link}</a>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Guide() {
  const m = useDefaultMetrics();

  return (
    <main className="page guide" data-testid="guide">
      <h1>Guide</h1>

      <JudgeSteps />

      <section>
        <h2>Render from Blender</h2>
        <AddonInstall />
      </section>

      <section>
        <h2>Real vs Simulated</h2>
        <table className="table real" data-testid="real-vs-simulated">
          <thead><tr><th>Component</th><th>Status</th><th>Notes</th></tr></thead>
          <tbody>
            {REAL_VS_SIMULATED.map((r) => <tr key={r[0]}>{r.map((c) => <td key={c}>{c}</td>)}</tr>)}
          </tbody>
        </table>
      </section>

      <section>
        <div className="section-head">
          <h2>Metrics</h2>
          {m.state === 'ok' && <span data-testid="metrics-run">Recorded run <span className="num">{m.run}</span></span>}
        </div>
        <table className="table metrics" data-testid="metrics-table">
          <thead><tr><th>Stage</th><th className="r">p50, ms</th><th className="r">p95, ms</th></tr></thead>
          <tbody>
            {m.state === 'ok' ? (
              <>
                {STAGES.map(([label, f]) => (
                  <tr key={f}><td>{label}</td>{stageCells(m.s[f]).map((v, j) => <td key={j} className="num r">{v}</td>)}</tr>
                ))}
                <tr><td>Success rate</td><td colSpan={2} className="num r">{(m.s.success_rate * 100).toFixed(1)}% ({m.s.passed}/{m.s.frames})</td></tr>
                <tr><td>Frames</td><td colSpan={2} className="num r">{m.s.frames}</td></tr>
                <tr><td>Fees total, CKB</td><td colSpan={2} className="num r">{formatCkb(m.s.fee_total)}</td></tr>
              </>
            ) : (
              <tr><td colSpan={3} className="muted">{metricsNote(m)}</td></tr>
            )}
          </tbody>
        </table>
      </section>
    </main>
  );
}
