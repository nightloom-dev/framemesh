import { useEffect, useRef, useState } from 'react';
import { LandingFx, N, type DemoPhase, type FxState } from './landing-fx.ts';
import './landing.css';

const STATUS: Record<DemoPhase, string> = {
  idle: 'Frame 12 is waiting, encrypted.',
  paying: 'Paying 0.15 CKB over Fiber…',
  reveal: 'Key received. Decrypting and checking…',
  verified: 'Verified.',
  rejected: 'Rejected.',
};
const GEAR = ['RTX 4090 · OptiX', 'RTX 3090 · CUDA', 'Ryzen 9 7950X · CPU'];
const f4 = (n: number) => n.toFixed(4);

const INITIAL: FxState = {
  done: new Array<boolean>(N).fill(false),
  dom: [],
  demo: { phase: 'idle', checks: [], bad: false },
  path: { paid: 0, hub: 0, w: [0, 0, 0] },
};

/** Landing page at `/`, ported from the "FrameMesh: hero" mockup; outside the app shell, sends no /api requests. Numbers are samples. */
export function Landing() {
  const hero = useRef<HTMLCanvasElement>(null);
  const word = useRef<HTMLCanvasElement>(null);
  const demo = useRef<HTMLCanvasElement>(null);
  const path = useRef<HTMLDivElement>(null);
  const fx = useRef<LandingFx | null>(null);
  const [s, setS] = useState<FxState>(INITIAL);

  useEffect(() => {
    if (!hero.current || !word.current || !demo.current || !path.current) return;
    const f = new LandingFx({ hero: hero.current, word: word.current, demo: demo.current, path: path.current }, (p) => setS((o) => ({ ...o, ...p })));
    fx.current = f;
    return () => {
      f.destroy();
      fx.current = null;
    };
  }, []);

  const count = s.done.filter(Boolean).length;
  const d = s.demo;
  const busy = d.phase === 'paying' || d.phase === 'reveal';
  const ended = d.phase === 'verified' || d.phase === 'rejected';

  return (
    <div className="landing" id="top" data-testid="page-landing" data-lit={count > 0 ? 'true' : undefined}>
      <div className="l-first">
        <nav className="l-nav" aria-label="FrameMesh">
          <a href="#top" className="l-logo">
            <span aria-hidden="true" className="l-mark"><span /><span /><span /></span>FrameMesh
          </a>
          <a href="#try">Try a frame</a>
          <a href="#fiber">Payments</a>
          <a href="#start">Add-on</a>
        </nav>

        <div className="l-hero">
          <h1><span className="l-dim">Render on strangers' GPUs.</span><br />Pay frame by frame.</h1>
          <p className="l-text l-lead">FrameMesh is a peer-to-peer Blender render farm. Each frame is paid over Fiber and checked in your browser as it arrives. A bad frame costs you one frame, then that worker is cut off. Nothing is prepaid to the farm.</p>
          <div className="l-ctas">
            <a href="/studio" className="l-cta" data-testid="landing-open-studio">Open the Studio</a>
            <a href="#start" className="l-link">Get the Blender add-on</a>
          </div>
        </div>

        <div className="l-band">
          <div className="l-band-head">
            <div className="l-count">{count}<span className="l-dim"> / 24 verified</span></div>
          </div>
          <div className="l-labels" aria-hidden="true">
            {s.done.map((v, i) => <div key={i} data-on={v ? 'true' : undefined}>{String(i + 1).padStart(2, '0')}</div>)}
          </div>
          <div className="l-band-box">
            <canvas ref={hero} role="img" aria-label="Twenty-four vertical slices, one per frame of the sample animation. Each resolves from noise to colour as its frame is verified." />
            <button type="button" className="l-replay" onClick={() => fx.current?.replay()}>Replay</button>
          </div>
        </div>
      </div>

      <section id="try" className="l-try">
        <div className="l-try-text">
          <h2>Pay for one frame yourself.</h2>
          <p className="l-text">The worker sends the frame encrypted. You pay over Fiber, and the secret that settles the payment is the key that opens the picture. Then your browser checks it against your own low-resolution reference.</p>
          <div className="l-buttons">
            <button type="button" className="l-btn l-btn-main" disabled={busy} onClick={() => fx.current?.pay()}>Pay 0.15 CKB</button>
            <button type="button" className="l-btn l-btn-second" disabled={busy} onClick={() => fx.current?.garbage()}>Send a garbage frame</button>
          </div>
          <div className="l-status" aria-live="polite">
            <div className="l-status-head" data-bad={d.phase === 'rejected' ? 'true' : undefined}>{STATUS[d.phase]}</div>
            {d.checks.map((c) => (
              <div key={c.text} className="l-check" data-bad={c.bad ? 'true' : undefined}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  {c.bad ? <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" /> : <path d="M3 8.5l3.2 3.2L13 4.8" stroke="currentColor" strokeWidth="1.6" />}
                </svg>
                <span className="l-check-text">{c.text}</span>
                <span className="l-dim">{c.value}</span>
              </div>
            ))}
            {ended && (
              <>
                <div className="l-dim">
                  {d.phase === 'rejected'
                    ? 'You lost this one frame, 0.15 CKB. The worker is cut off and gets nothing more.'
                    : 'You paid 0.15 CKB: 0.1425 to the worker, 0.0075 to the hub.'}
                </div>
                <button type="button" className="l-again" onClick={() => fx.current?.reset()}>Start over</button>
              </>
            )}
          </div>
        </div>
        <div className="l-try-demo">
          <div className="l-frame">
            <canvas ref={demo} role="img" aria-label="Frame 12 of the sample render. It stays as noise until it is paid for." />
            {(d.phase === 'idle' || d.phase === 'paying') && <div className="l-lock">Frame 12 · encrypted · 0.15 CKB</div>}
          </div>
          <div className="l-route">
            <div
              aria-hidden="true"
              className="l-route-dot"
              style={{ left: d.phase === 'idle' ? '3%' : '97%', opacity: d.phase === 'paying' ? 1 : 0, background: s.dom[11] ?? '#EDEDED' }}
            />
            <div className="l-route-node">You</div>
            <div className="l-route-line" />
            <div className="l-route-node">Hub, keeps 5%</div>
            <div className="l-route-line" />
            <div className="l-route-node">Worker W2</div>
          </div>
          <div className="l-note">Sample frame and sample values.</div>
        </div>
      </section>

      <section id="fiber" className="l-fiber">
        <div className="l-fiber-head">
          <h2>Two hops.<br />One payment per frame.</h2>
          <p className="l-text">Your node keeps a Fiber channel to the hub. The hub routes every payment to the worker that rendered the frame and keeps 5% inside the route. It never holds a deposit.</p>
        </div>
        <div className="l-scroll">
          <div className="l-path" ref={path}>
            <canvas aria-hidden="true" />
            <div className="l-node" data-node="you">
              <div className="l-node-cap">You</div>
              <div className="l-node-num">{f4(s.path.paid)}</div>
              <div className="l-node-cap">CKB paid</div>
            </div>
            <div className="l-node" data-node="hub">
              <div className="l-node-cap">Hub</div>
              <div className="l-node-num">{f4(s.path.hub)}</div>
              <div className="l-node-cap">CKB kept, 5%</div>
            </div>
            <div className="l-workers">
              {GEAR.map((gear, k) => (
                <div key={gear} className="l-worker" data-node="w">
                  <div className="l-worker-name"><b>W{k + 1}</b><span className="l-dim"> · {gear}</span></div>
                  <div className="l-worker-num">{f4(s.path.w[k] ?? 0)}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="l-stats">
          <div className="l-stat"><div className="l-big">0.15 CKB</div><div className="l-dim">per frame in the sample render</div></div>
          <div className="l-stat"><div className="l-big">~260 ms</div><div className="l-dim">to settle one payment</div></div>
          <div className="l-stat"><div className="l-big">1 frame</div><div className="l-dim">the most a bad worker can cost you</div></div>
        </div>
        <div className="l-note">Sample numbers from a test run.</div>
      </section>

      <section id="start" className="l-start">
        <div>
          <h2>Start in the browser.</h2>
          <p className="l-text">The hosted Studio runs the artist and worker nodes on our server. A test render takes about two minutes and there is nothing to install.</p>
          <a href="/studio" className="l-cta">Open the Studio</a>
        </div>
        <div>
          <h2>Or render from Blender.</h2>
          <p className="l-text">framemesh_addon.py adds a FrameMesh panel to Render Properties. A local Fiber node starts in the background: you hold the channel and the keys, and the hub only routes payments.</p>
          <div className="l-dl">
            <a href="/framemesh_addon.py" download className="l-btn-link">Download the add-on</a>
            <span className="l-dim l-small">Blender 4.x and newer · one .py file · open source</span>
          </div>
          <ol className="l-steps">
            <li><span>1</span><span>Download framemesh_addon.py.</span></li>
            <li><span>2</span><span>In Blender, open Edit › Preferences › Add-ons, choose Install from Disk and enable FrameMesh.</span></li>
            <li><span>3</span><span>Open Render Properties › FrameMesh, paste the coordinator URL and press Render over Fiber.</span></li>
          </ol>
        </div>
      </section>

      <footer className="l-foot">
        <div className="l-foot-top">
          <div className="l-receipt">
            <div className="l-strong">Receipt for the render at the top of this page</div>
            <div className="l-bars" aria-hidden="true">
              {s.done.map((v, i) => <i key={i} data-on={v ? 'true' : undefined} style={v ? { background: s.dom[i] ?? '#EDEDED' } : undefined} />)}
            </div>
            <div className="l-row"><span>Frames verified</span><span className="l-dots" /><span>{count} of 24</span></div>
            <div className="l-row"><span>Price per frame</span><span className="l-dots" /><span>0.1500 CKB</span></div>
            <div className="l-row"><span>To workers</span><span className="l-dots" /><span>{f4(count * 0.1425)} CKB</span></div>
            <div className="l-row"><span>Hub fee, 5%</span><span className="l-dots" /><span>{f4(count * 0.0075)} CKB</span></div>
            <div className="l-row"><span>Lost to bad frames</span><span className="l-dots" /><span>0.0000 CKB</span></div>
            <div className="l-row"><span>Prepaid to the farm</span><span className="l-dots" /><span>0.0000 CKB</span></div>
            <div className="l-row l-total"><span>Total</span><span className="l-fill" /><span>{f4(count * 0.15)} CKB</span></div>
          </div>
          <div className="l-foot-cols">
            <div className="l-foot-col">
              <div className="l-strong">Product</div>
              <a href="/studio">Studio</a>
              <a href="/renders">Renders</a>
              <a href="/network">Fleet &amp; Network</a>
              <a href="/addon">Add-on</a>
            </div>
            <div className="l-foot-col">
              <div className="l-strong">On this page</div>
              <a href="#try">Try a frame</a>
              <a href="#fiber">Payments</a>
              <a href="#start">Start</a>
            </div>
            <div className="l-foot-col">
              <div className="l-strong">Built on</div>
              <div>Blender Cycles</div>
              <div>Fiber Network</div>
              <div>Nervos CKB</div>
            </div>
          </div>
        </div>
        <div className="l-foot-note">
          <div>Built for the Fiber Network Product Hackathon, December 2026.</div>
        </div>
        <div className="l-word-box" aria-hidden="true">
          <div className="l-word-under" />
          <canvas ref={word} />
          <div className="l-word"><div>FrameMesh</div></div>
        </div>
      </footer>
    </div>
  );
}
