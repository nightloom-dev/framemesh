import { useState } from 'react';
import { formatCkb } from '../format.ts';
import './guide.css';
import { JUDGE_STEPS, parseSteps, stageCells, STEPS_KEY, toggleStep } from './guide.ts';
import { metricsNote, useDefaultMetrics } from './metrics.ts';

// What runs for real in the hosted demo and what is simulated.
const REAL_VS_SIMULATED: [string, string, string][] = [
  ['5 fnn v0.10.1 nodes, channels, multihop, 5% Hub fee', 'Real · Pudge testnet', 'Funding transactions in Explorer; Hub peers with a public node'],
  ['Blender Cycles render', 'Real', 'Rendered during the demo: 3 blender -b processes on the server, CPU'],
  ['AES-256-GCM, SHA-256(preimage), decryption', 'Real', 'WebCrypto in your browser; the authoritative check is the same code on the server'],
  ['Checks, circuit breaker, 3 attacks', 'Real', 'A button turns the attack on: W2 starts cheating on command'],
  ['Worker Stake Cell, Reputation Cell', 'Real · Pudge testnet', 'The coordinator signs reputation, not the worker; no slashing'],
  ['Blender add-on', 'Real', 'The server decrypts and checks frames for it'],
  ['Your side', 'Simulated · hosted', 'Your node and its payment service run on our VPS; your own CKB is not spent'],
  ['Workers', 'Simulated · hosted', '3 of our containers on one VPS; in production, other people\'s machines'],
  ['Channel rebalance', 'Service', 'Workers return CKB to you so the demo does not stall'],
  ['Money', 'Testnet', 'Test CKB with no monetary value'],
  ['Recording', 'Recording', 'A real past render; checked again, no payments while watching'],
];

const STAGES = [
  ['Render', 'render_ms'],
  ['Encrypt', 'encrypt_ms'],
  ['Payment', 'payment_ms'],
  ['Verify', 'verify_ms'],
] as const;

const READ_SCREENS: [string, string][] = [
  ['What you pay and what you can lose', 'You pay for each frame as it arrives, before your browser checks it. If a check fails, the circuit breaker cuts that worker off at once, so a worker that cheats costs you at most one frame. Renders shows that as Lost.'],
  ['Studio', 'Left: set up a new render, or the settings and controls of the open one. Centre: the frame, its barcode and the grid of frames. Right: the selected frame, the log and the workers.'],
  ['Renders', 'Every render from this browser and the recorded render, newest first. Open one to check its frames and receipts.'],
  ['Fleet & Network', 'The hub takes its fee inside the route and holds no deposits. Payments run You → Hub → Worker. The preimage that settles each payment is that frame’s AES key, so it stays inside the channel.'],
  ['Blender add-on', 'It adds a FrameMesh panel to Render Properties and sends the scene to the stand. In this hosted stand your node and the worker nodes run on our server, and the server decrypts and checks the frames for the add-on.'],
];

// No USD (CKB only in the UI): other rails' prices are given as fractions of the per-frame payment.
const FIBER: [string, string, string, string][] = [
  ['Cards, Stripe', 'fiat rails', 'Fee ≈ 1000%', 'The fixed minimum card fee is ten times the payment. Stripe is not available in about 145 countries.'],
  ['Public L1 or L2', 'Base, Solana and similar', 'Key leaks', 'Revealing the preimage on a public chain publishes the AES key: anyone could decrypt the frames. Hundreds of transactions per clip also expose volumes and counterparties.'],
  ['Bitcoin Lightning', 'BOLT #3', 'Below dust', 'HTLCs under roughly 1,000–3,000 sats, 30–90 frame payments, are trimmed, so a frame payment has no on-chain protection at force-close. Opening a channel costs as much as hundreds of frames.'],
  ['Fiber on CKB', 'fnn v0.10.1', 'Works', 'A channel opens for a small fraction of one frame payment and has no trimmed-HTLC dust problem. The preimage stays inside the channel. The hub fee is native routing, and stake and reputation live in CKB L1 cells.'],
];

/** 2-minute judge test: checklist; checkmarks are kept in localStorage (STEPS_KEY). */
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
        <h1>2-minute judge test</h1>
        <span>
          <span className="num" data-testid="guide-count">{done} / {steps.length}</span> done
          {done > 0 && <button type="button" className="quiet reset" onClick={() => save(steps.map(() => false))}>Reset</button>}
        </span>
      </div>
      <ol>
        {JUDGE_STEPS.map((st, i) => (
          <li key={i} data-testid={`guide-step-${i + 1}`} data-done={steps[i] ? 'true' : undefined}>
            <label>
              <input type="checkbox" checked={steps[i]} onChange={() => save(toggleStep(steps, i))} />
              <span>
                <b>{st.title}</b>
                <span className="muted">{st.text}</span>
              </span>
            </label>
            <a className="button raised" href={st.href}>{st.link}</a>
          </li>
        ))}
      </ol>
      <p className="muted">Testnet slow today? <a href="/recording">Watch the recording</a>: a real testnet render with the same checks and receipts.</p>
    </section>
  );
}

export function Guide() {
  const m = useDefaultMetrics();

  return (
    <main className="page guide" data-testid="guide">
      <div className="guide-cols">
        <JudgeSteps />

        <section>
          <h2>How to read the screens</h2>
          <dl className="screens">
            {READ_SCREENS.map(([h, t]) => <div key={h}><dt>{h}</dt><dd>{t}</dd></div>)}
          </dl>
        </section>
      </div>

      <section>
        <h2>What is real, what is simulated</h2>
        <table className="table real" data-testid="real-vs-simulated">
          <thead><tr><th>Component</th><th>Hosted demo</th><th>Notes</th></tr></thead>
          <tbody>
            {REAL_VS_SIMULATED.map((r) => <tr key={r[0]}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}
          </tbody>
        </table>
      </section>

      <section>
        <div className="section-head">
          <h2>Benchmarks</h2>
          {m.state === 'ok' && <span data-testid="metrics-run">Recorded render <code>{m.run}</code></span>}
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

      <section>
        <h2>Why only Fiber</h2>
        <p className="muted">A frame is a micropayment, and the secret that settles the payment is also the key that decrypts the frame. Every other rail breaks on one of the two.</p>
        <table className="table fiber" data-testid="why-fiber">
          <thead><tr><th>Rail</th><th>For a frame payment</th><th>Why</th></tr></thead>
          <tbody>
            {FIBER.map(([rail, sub, verdict, why]) => (
              <tr key={rail}><td>{rail}<br /><span className="muted">{sub}</span></td><td>{verdict}</td><td>{why}</td></tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
