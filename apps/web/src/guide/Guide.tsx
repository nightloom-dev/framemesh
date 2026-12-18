import { useState } from 'react';
import { formatCkb } from '../format.ts';
import './guide.css';
import { JUDGE_STEPS, parseSteps, stageCells, STEPS_KEY, toggleStep } from './guide.ts';
import { metricsNote, useDefaultMetrics } from './metrics.ts';

// SPEC §11, дословно по смыслу; AC-27 проверяет все строки.
const REAL_VS_SIMULATED: [string, string, string][] = [
  ['5 fnn v0.10.1 nodes, channels, multihop, 5% Hub fee', 'REAL · Pudge Testnet', 'Funding txs in Explorer; Hub peers with a public node'],
  ['Blender Cycles render', 'REAL', 'Rendered during the demo: 3 blender -b processes on the server, CPU'],
  ['AES-256-GCM, SHA-256(preimage), decryption', 'REAL', "WebCrypto in the judge's browser; the authoritative verdict is the same code on the server"],
  ['Verifier, Circuit Breaker, 3 attacks', 'REAL', 'A button turns the attack on: W2 starts cheating on command'],
  ['Worker Stake Cell, Reputation Cell', 'REAL · Pudge Testnet', 'The coordinator signs reputation, not the worker; no slashing'],
  ['Blender Add-on', 'REAL', 'Decryption and verification are done for it by the server'],
  ['Artist side', 'HOSTED TOPOLOGY', "Artist node and artist-agent on our VPS; the judge's wallet does not pay"],
  ['Workers', 'HOSTED TOPOLOGY', '3 of our containers on one VPS; in production, other people\'s machines'],
  ['Channel rebalance', 'SERVICE', 'Workers return CKB to the artist so the demo does not stall'],
  ['Money', 'TESTNET', 'Test CKB with no monetary value'],
  ['Replay', 'RECORDING', 'A real past run; re-verified, no payments while watching'],
];

const STAGES = [
  ['Render', 'render_ms', '1.5–3 s'],
  ['Encrypt', 'encrypt_ms', '—'],
  ['Payment', 'payment_ms', '150–300 ms'],
  ['Verify', 'verify_ms', '≤ 20 ms'],
] as const;

const READ_SCREENS: [string, string][] = [
  ['What you pay and what you can lose', 'You pay for each frame as it arrives, before your browser checks it. If a check fails, the circuit breaker cuts that worker off at once, so a worker that cheats costs you at most one frame. Renders shows that as Lost.'],
  ['Studio', 'Left: set up a new render, or the settings and controls of the open one. Centre: the frame and the grid of frames. Right: the selected frame, the log and the workers.'],
  ['Renders', 'Every render run from this browser and the recorded run, newest first. Open one to check its proofs frame by frame.'],
  ['Fleet & Network', 'The hub takes its fee inside the route and holds no deposits. Payments run Artist → Hub → Worker. The preimage that settles each payment is that frame’s AES key, so it stays inside the channel.'],
  ['Blender add-on', 'It adds a FrameMesh panel to Render Properties and sends the scene to the stand. In this hosted stand the Artist and Worker nodes run on our server, and the server decrypts and verifies the frames for the add-on.'],
];

const FIBER: [string, string, string, string][] = [
  ['Cards, Stripe', 'fiat rails', 'FEE ≈ 1000%', 'The minimum fee of $0.30 + 2.9% is ten times the payment. Stripe is not available in about 145 countries.'],
  ['Public L1 or L2', 'Base, Solana and similar', 'KEY LEAKS', 'Revealing the preimage on a public chain publishes the AES key: anyone could decrypt the studio’s frames. Hundreds of transactions per clip also expose volumes and counterparties.'],
  ['Bitcoin Lightning', 'BOLT #3', 'BELOW DUST', 'HTLCs under roughly 1,000–3,000 sats ($0.90–$2.70) are trimmed, so a $0.03 payment has no on-chain protection at force-close. Opening a channel costs $5–$20.'],
  ['Fiber on CKB', 'fnn v0.10.1', 'WORKS', 'A channel opens for about $0.0001 and has no trimmed-HTLC dust problem. The preimage stays inside the channel. The hub fee is native routing, and stake and reputation live in CKB L1 cells.'],
];

/** 2-minute judge test: чеклист с полосой прогресса, общий для /guide и Overview; отметки — в localStorage (STEPS_KEY). */
export function JudgeSteps() {
  const [steps, setSteps] = useState(() => parseSteps(localStorage.getItem(STEPS_KEY)));
  const save = (next: boolean[]) => {
    setSteps(next);
    localStorage.setItem(STEPS_KEY, JSON.stringify(next));
  };
  const done = steps.filter(Boolean).length;
  return (
    <section className="judge-steps">
      <div className="section-head">
        <h2>2-minute judge test</h2>
        <span className="progress">
          <progress value={done} max={steps.length} aria-label="Steps done" />
          <span className="num" data-testid="guide-count">{done} / {steps.length}</span> done
          <button type="button" onClick={() => save(steps.map(() => false))}>Reset</button>
        </span>
      </div>
      <p className="muted">Five steps, about twenty seconds each. Tick a step when you have done it.</p>
      <ol>
        {JUDGE_STEPS.map((st, i) => (
          <li key={i} data-testid={`guide-step-${i + 1}`} data-done={steps[i] ? 'true' : undefined}>
            <label>
              <input type="checkbox" checked={steps[i]} onChange={() => save(toggleStep(steps, i))} />
              <span>
                <b><span className="num">0{i + 1}</span> {st.title}</b>
                <span className="muted">{st.text}</span>
              </span>
            </label>
            <a className="button" href={st.href}>{st.link}</a>
          </li>
        ))}
      </ol>
      <p className="callout"><span><b>Testnet slow today?</b> The recorded run is a real testnet render with the same crypto proofs.</span><a className="button" href="/recording">Watch the recording</a></p>
      <p className="callout"><span><b>Want to see the nodes first?</b> Channels, funding transactions and workers are on one page.</span><a className="button" href="/network">Open Fleet &amp; Network</a></p>
    </section>
  );
}

export function Guide() {
  const m = useDefaultMetrics();

  return (
    <main className="page guide" data-testid="guide">
      <JudgeSteps />

      <section>
        <div className="section-head"><h2>How to read the screens</h2><span>What each page shows, and what you pay for.</span></div>
        <div className="cards">
          {READ_SCREENS.map(([h, t]) => <div key={h} className="card"><h3>{h}</h3><p>{t}</p></div>)}
        </div>
      </section>

      <section>
        <div className="section-head"><h2>What is real, what is simulated</h2><span>The hosted demo, component by component.</span></div>
        <table className="table real" data-testid="real-vs-simulated">
          <thead><tr><th>Component</th><th>Hosted demo</th><th>Notes</th></tr></thead>
          <tbody>
            {REAL_VS_SIMULATED.map((r) => <tr key={r[0]}>{r.map((c) => <td key={c}>{c}</td>)}</tr>)}
          </tbody>
        </table>
      </section>

      <section>
        <div className="section-head">
          <h2>Benchmarks</h2>
          {m.state === 'ok' && <span data-testid="metrics-run">Recorded run <span className="num">{m.run}</span></span>}
        </div>
        <table className="table metrics" data-testid="metrics-table">
          <thead><tr><th>Stage</th><th className="r">p50, ms</th><th className="r">p95, ms</th><th className="r">Budget</th></tr></thead>
          <tbody>
            {m.state === 'ok' ? (
              <>
                {STAGES.map(([label, f, budget]) => (
                  <tr key={f}><td>{label}</td>{stageCells(m.s[f]).map((v, j) => <td key={j} className="num r">{v}</td>)}<td className="r">{budget}</td></tr>
                ))}
                <tr><td>Success rate</td><td colSpan={3} className="num r">{(m.s.success_rate * 100).toFixed(1)}% ({m.s.passed}/{m.s.frames})</td></tr>
                <tr><td>Frames</td><td colSpan={3} className="num r">{m.s.frames}</td></tr>
                <tr><td>Fees total, CKB</td><td colSpan={3} className="num r">{formatCkb(m.s.fee_total)}</td></tr>
              </>
            ) : (
              <tr><td colSpan={4} className="muted">{metricsNote(m)}</td></tr>
            )}
          </tbody>
        </table>
      </section>

      <section>
        <div className="section-head"><h2>Why only Fiber</h2></div>
        <p className="muted">A frame costs about $0.03, and the secret that settles the payment is also the key that decrypts the frame. Every other rail breaks on one of the two.</p>
        <table className="table fiber" data-testid="why-fiber">
          <thead><tr><th>Rail</th><th>At $0.03 a frame</th><th>Why</th></tr></thead>
          <tbody>
            {FIBER.map(([rail, sub, verdict, why]) => (
              <tr key={rail}><td><b>{rail}</b><br /><span className="muted">{sub}</span></td><td>{verdict}</td><td>{why}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
