import { useEffect, useState } from 'react';
import { DEFAULT_PRICE_PER_FRAME, summarizeMetrics, type MetricsSummary } from '@framemesh/protocol';
import { formatCkb } from '../format.ts';
import { loadDefaultMetrics, stageCells } from '../guide/guide.ts';
import { replayHref } from '../routes.ts';
import './landing.css';

const STEPS = [
  ['Render', 'A worker renders the frame with Blender Cycles.'],
  ['Encrypt', 'The worker encrypts it with a key that is also the preimage of its payment invoice.'],
  ['Pay', 'You pay the invoice over Fiber and receive the key privately inside the channel.'],
  ['Verify', 'Your browser decrypts and verifies the frame itself. A worker that cheats is cut off after the first bad frame.'],
];

const WHY = [
  'Payments are small and fast enough to pay for every single frame.',
  'The preimage reaches only the payer, inside the channel, so it works as a decryption key (on a public chain everyone would see it).',
  'The Hub fee is taken by the protocol while forwarding. The Hub holds no deposits, and on pause the unspent remainder stays in your channel.',
];

type Metrics = { state: 'loading' } | { state: 'none' } | { state: 'error'; message: string } | { state: 'ok'; run: string; s: MetricsSummary };

export function Landing() {
  const [m, setM] = useState<Metrics>({ state: 'loading' });
  useEffect(() => {
    loadDefaultMetrics().then(
      (r) => setM(r ? { state: 'ok', run: r.run, s: summarizeMetrics(r.rows) } : { state: 'none' }),
      (e: unknown) => setM({ state: 'error', message: e instanceof Error ? e.message : String(e) }),
    );
  }, []);

  return (
    <main className="page page-landing" data-testid="page-landing">
      <section id="hero">
        <h1>Peer-to-peer Blender Cycles rendering, paid frame by frame over Fiber.</h1>
        <p>Each frame is encrypted with a key that is the preimage of its payment: you unlock it by paying, check it in your browser, and never lose more than the price of one frame.</p>
        <p className="actions">
          <a className="button" href="/app" data-testid="launch-app">Launch app</a>
          <a href={replayHref()} data-testid="watch-replay">Watch a recorded run</a>
        </p>
        <p className="muted">No sign-up and no wallet. CKB Pudge Testnet, test CKB only.</p>
      </section>

      <section id="how">
        <h2>How it works</h2>
        <ol>
          {STEPS.map(([t, d]) => <li key={t}><strong>{t}.</strong> {d}</li>)}
        </ol>
      </section>

      <section id="why-fiber">
        <h2>Why Fiber</h2>
        <ul>{WHY.map((w) => <li key={w}>{w}</li>)}</ul>
      </section>

      <section id="measured" data-testid="landing-metrics">
        <h2>Measured, not promised</h2>
        {m.state === 'ok' ? (
          <>
            <p>Recorded run: <span className="num">{m.run}</span></p>
            <table>
              <thead><tr><th>Stage</th><th>p50, ms</th><th>p95, ms</th></tr></thead>
              <tbody>
                <tr><td>Payment</td>{stageCells(m.s.payment_ms).map((v, j) => <td key={j} className="num">{v}</td>)}</tr>
                <tr><td>Verify</td>{stageCells(m.s.verify_ms).map((v, j) => <td key={j} className="num">{v}</td>)}</tr>
                <tr><td>Success rate</td><td colSpan={2} className="num">{(m.s.success_rate * 100).toFixed(1)}% ({m.s.passed}/{m.s.frames})</td></tr>
                <tr><td>Frames</td><td colSpan={2} className="num">{m.s.frames}</td></tr>
              </tbody>
            </table>
          </>
        ) : (
          <p>{m.state === 'loading' ? 'Loading…' : m.state === 'none' ? 'No recorded run yet' : `Metrics unavailable: ${m.message}`}</p>
        )}
      </section>

      <section id="pricing">
        <h2>Pricing</h2>
        <p>Default price: <span className="num">{formatCkb(DEFAULT_PRICE_PER_FRAME)}</span> CKB per frame. The Hub fee is 5%, taken by the protocol while forwarding. The Hub holds no deposits; on pause the unspent remainder stays in your channel.</p>
      </section>

      <section id="addon">
        <h2>For Blender</h2>
        <p>Render from inside Blender with the FrameMesh add-on. <a href="/app/addon">Get the add-on</a></p>
      </section>

      <section id="real-vs-simulated">
        <h2>Real vs simulated</h2>
        <p>Real: fnn v0.10.1 nodes and channels on Pudge Testnet, multihop with the 5% Hub fee, Blender Cycles rendering, AES-256-GCM encryption, verification in your browser, the Circuit Breaker and the three attacks, the Worker Stake Cell and Reputation Cell on Pudge Testnet, the Blender add-on.</p>
        <p>Simulated: the artist side (our node pays, not your wallet), the three workers (our containers on one VPS), and the money itself (test CKB with no value). Channel rebalancing is a service step: workers return CKB to the artist so the demo keeps running. Replay is a recording of a real past run. <a href="/guide">Full table</a></p>
      </section>

      <section id="judges">
        <h2>For judges</h2>
        <p><a href="/guide">Judges&apos; 2-Minute Test</a></p>
      </section>

      <footer className="landing-footer">
        <a href="/app">App</a> <a href="/guide">Guide</a> <a href="/app/addon">Add-on</a> <a href={replayHref()}>Recorded run</a>
      </footer>
    </main>
  );
}
