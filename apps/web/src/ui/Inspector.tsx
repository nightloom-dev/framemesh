import { useEffect, useRef, useState } from 'react';
import { DEFAULT_THRESHOLDS, decodePng, fromBase64, TILE_SIZE, type FrameRefs, type RgbaImage } from '@framemesh/protocol';
import { formatCkb, formatMetric as n, formatMs, formatPaid, shortHex, workerLabel } from '../format.ts';
import { useJobSession } from '../session.tsx';
import { useFrameCheck } from '../verify/index.ts';
import { cellState } from '../verify/logic.ts';
import { bitmapHistogram, frameBitmap } from './bitmaps.ts';
import { CopyButton } from './CopyButton.tsx';
import { CloseIcon } from './icons.tsx';
import { attemptNote, checksSummary, cropRgba, frameChecks, isEscape, paidResult, sha256Matches, shownAttempt } from './inspector.ts';
import { CB_REASON_TEXT } from './rogue.ts';
import './inspector.css';

function Canvas({ rgba, testid }: { rgba: Uint8ClampedArray | RgbaImage | null; testid: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !rgba) return;
    const img = 'data' in rgba ? rgba : { width: TILE_SIZE, height: TILE_SIZE, data: rgba };
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  }, [rgba]);
  return <canvas ref={ref} data-testid={testid} />;
}

/** Reference tile and the decrypted frame's crop at (x, y); only on TILE_FAIL. */
function Tiles({ refs, png }: { refs: FrameRefs; png: Uint8Array }) {
  const [tiles, setTiles] = useState<{ ref: RgbaImage; crop: Uint8ClampedArray } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([decodePng(fromBase64(refs.tile_png)), decodePng(png)])
      .then(([ref, frame]) => live && setTiles({ ref, crop: cropRgba(frame, refs.x, refs.y, TILE_SIZE) }))
      .catch(() => {});
    return () => void (live = false);
  }, [refs, png]);
  return (
    <div className="tiles" data-testid="inspector-tiles">
      <figure><Canvas rgba={tiles?.ref ?? null} testid="tile-ref" /><figcaption>Your reference</figcaption></figure>
      <figure><Canvas rgba={tiles?.crop ?? null} testid="tile-crop" /><figcaption>Worker crop</figcaption></figure>
    </div>
  );
}

const y = (v: number) => (16 - (v / 255) * 16).toFixed(1);
const steps = (h: Uint8Array) => Array.from(h, (v, i) => `V${y(v)}H${i + 1}`).join('');

/** Overlaid luminance histograms: the reference render as a neutral fill, the worker's frame as an accent-colored line. */
function Histograms({ refPng, png, hash }: { refPng: string; png: Uint8Array; hash: string }) {
  const [h, setH] = useState<{ ref: Uint8Array; got: Uint8Array } | null>(null);
  useEffect(() => {
    let live = true;
    Promise.all([createImageBitmap(new Blob([fromBase64(refPng) as BlobPart], { type: 'image/png' })), frameBitmap(hash, png)])
      .then(([a, b]) => {
        const [ref, got] = [bitmapHistogram(a), bitmapHistogram(b)];
        if (live && ref && got) setH({ ref, got });
      })
      .catch(() => {});
    return () => void (live = false);
  }, [refPng, png, hash]);
  if (!h) return null;
  return (
    <figure className="histogram" data-testid="inspector-histogram">
      <svg viewBox="0 0 32 16" preserveAspectRatio="none" aria-hidden="true">
        <path className="ref" d={`M0 16${steps(h.ref)}V16Z`} />
        <path className="got" d={`M0 ${y(h.got[0] ?? 0)}${steps(h.got)}`} />
      </svg>
      <figcaption><span className="ref">Your reference</span><span className="got">Worker frame</span></figcaption>
    </figure>
  );
}

/** Hash as start…end, full value in title; one-button copy. */
function Hash({ value, testid, label }: { value: string; testid: string; label: string }) {
  return (
    <dd data-testid={testid} title={value} data-full={value}>
      <span className="hash">{shortHex(value, 10, 6)}</span>
      <CopyButton value={value} label={`Copy ${label}`} />
    </dd>
  );
}

/** A metric next to its threshold. */
function Metric({ label, value, min, testid }: { label?: string; value: number | null | undefined; min: number; testid: string }) {
  return (
    <span className="metric">
      {label && <>{label} </>}
      <span data-testid={testid}>{n(value)}</span>
      <span className="muted"> from {min.toFixed(2)}</span>
    </span>
  );
}

const MARK = { pass: '✓', fail: '✕', skip: '–' } as const;
const STATE_WORD = { assigned: 'Rendering', encrypted: 'Encrypted', paid: 'Paying', verified: 'Verified', failed: 'Failed' } as const;

export function Inspector() {
  const { view, selectedK, select, price } = useJobSession();
  const list = selectedK === null ? [] : (view.frames[selectedK] ?? []);
  const [picked, setPicked] = useState<number | null>(null);
  useEffect(() => setPicked(null), [selectedK]);
  const i = shownAttempt(list, picked);
  const a = list[i];
  const check = useFrameCheck(a?.payment_hash);
  const [shaOk, setShaOk] = useState<boolean | null>(null);
  useEffect(() => {
    setShaOk(null);
    if (!a?.preimage || !a.payment_hash) return;
    let live = true;
    sha256Matches(a.preimage, a.payment_hash).then((ok) => live && setShaOk(ok));
    return () => void (live = false);
  }, [a?.preimage, a?.payment_hash]);

  // frame is selected but has no attempt yet (the page renders Inspector only with a selected frame)
  if (!a || selectedK === null) {
    return (
      <section className="panel inspector" data-testid="inspector" data-status={view.status ?? ''}>
        <h2>Inspector</h2>
        <p className="muted">Select a frame in the grid.</p>
      </section>
    );
  }
  const close = () => {
    select(null);
    // don't lose focus to body: return it to the frame's grid cell
    document.querySelector<HTMLElement>(`[data-testid="frame-${selectedK}"]`)?.focus();
  };
  const r = paidResult(a, check?.result);
  const verdict = r?.verdict ?? a.verdict;
  const paid = !!a.preimage;
  const checks = frameChecks(verdict, shaOk, paid);
  const sum = checksSummary(checks, paid);
  const reason = sum.reason ?? (a.cb && CB_REASON_TEXT[a.cb.reason]);
  const note = attemptNote(list, i);
  const state = cellState(a, r?.verdict);
  const sha = !paid ? 'not paid yet' : shaOk === null ? '…' : shaOk ? 'SHA-256 match ✓' : 'SHA-256 mismatch ✕';
  const th = DEFAULT_THRESHOLDS;
  const verdictError = !r && check?.error ? `cannot verify: ${check.error}` : null;
  const fee = a.fee;
  const w = workerLabel(a.worker);
  return (
    <section
      className="panel inspector"
      data-testid="inspector"
      data-status={view.status ?? ''}
      onKeyDown={(e) => isEscape(e) && close()}
    >
      {/* frame number and state on one line here; the large frame shows only the number (§15.1) */}
      <div className="inspector-head">
        <h2 className="num">
          F{selectedK} · <span data-testid="inspector-state" data-state={state}>{STATE_WORD[state]}{state === 'failed' && reason ? `: ${reason}` : ''}</span>
        </h2>
        <button type="button" className="icon-button" data-testid="inspector-close" aria-label="Close" title="Close (Esc)" onClick={close}><CloseIcon /></button>
      </div>
      {note && (
        <p className="inspector-note" data-testid="inspector-note">
          <span>{note.text}</span>
          <button type="button" className="raised small" onClick={() => setPicked(note.target)}>{note.button}</button>
        </p>
      )}
      {list.length > 1 && (
        <div className="segmented attempts" role="group" aria-label="Attempt">
          {list.map((x, j) => (
            <button key={j} type="button" aria-pressed={j === i} data-testid={`inspector-attempt-${j}`} onClick={() => setPicked(j)}>
              #{j + 1} {workerLabel(x.worker)}
            </button>
          ))}
        </div>
      )}
      <details className="checks-fold" data-testid="inspector-checks" data-state={sum.state}>
        <summary><span className="mark" aria-hidden="true">{MARK[sum.state]}</span>{sum.text}</summary>
        <ul className="checks">
          {checks.map((c) => (
            <li key={c.id} data-check={c.id} data-state={c.state}>
              <span className="mark" aria-label={c.state}>{MARK[c.state]}</span>
              <span className="check-name">{c.name}</span>
              <span className="check-val num">
                {c.id === 'sha' && <span data-testid="inspector-sha-match">{sha}</span>}
                {c.id === 'gcm' && (c.state === 'skip' ? c.note : c.state === 'pass' ? 'OK' : 'authentication failed')}
                {c.id === 'ssim' && <Metric value={r ? r.ssim : a.ssim} min={th.ssim_min} testid="inspector-ssim" />}
                {c.id === 'tile' && (
                  <>
                    <Metric label={`${TILE_SIZE}×${TILE_SIZE}, SSIM`} value={r ? r.tile_score : a.tile_score} min={th.tile_ssim_min} testid="inspector-tile-score" />
                    <Metric label="sharpness" value={r ? r.laplace_ratio : a.laplace_ratio} min={th.laplace_ratio_min} testid="inspector-laplace" />
                  </>
                )}
                {c.state === 'skip' && c.id !== 'gcm' && <span className="muted"> {c.note}</span>}
              </span>
            </li>
          ))}
        </ul>
        <dl className="num">
          <dt>Preimage, AES key</dt>
          {a.preimage ? <Hash key={a.preimage} value={a.preimage} testid="inspector-preimage" label="preimage" /> : <dd data-testid="inspector-preimage">not paid yet</dd>}
          <dt>Verdict</dt>
          <dd>
            browser <span data-testid="inspector-verdict">{r?.verdict ?? verdictError ?? '—'}</span>
            {' · '}coordinator <span data-testid="inspector-server-verdict">{a.verdict ?? '—'}</span>
          </dd>
        </dl>
        {r?.png && check?.refs && a.payment_hash && <Histograms refPng={check.refs.ref_png} png={r.png} hash={a.payment_hash} />}
        {r?.verdict === 'TILE_FAIL' && r.png && check?.refs && <Tiles refs={check.refs} png={r.png} />}
      </details>
      <div className="groove" />
      {/* frame receipt: payment route, amounts as rows, hashes at the bottom */}
      <div className="receipt" data-testid="inspector-receipt">
        <p className="route muted" aria-label={`Payment route: you, the hub, ${w}`}>You → Hub → <span data-testid="inspector-worker">{w}</span></p>
        <dl className="num">
          <dt>You paid</dt><dd data-testid="inspector-artist-pays">{!paid ? 'not paid yet' : price == null ? '—' : `${formatPaid(price, fee)} CKB`}</dd>
          {paid && price != null && <><dt>{w} gets</dt><dd data-testid="inspector-worker-gets">{formatCkb(price)} CKB</dd></>}
          {paid && !!fee && <><dt>Hub fee</dt><dd data-testid="inspector-fee">{formatCkb(fee)} CKB</dd></>}
          {a.payment_ms != null && <><dt>Settled in</dt><dd data-testid="inspector-payment-ms">{formatMs(a.payment_ms)} ms</dd></>}
          {a.cb && <><dt>Lost</dt><dd data-testid="inspector-cb">{formatCkb(a.cb.loss)} CKB</dd></>}
          {a.invoice && <><dt>Invoice</dt><Hash key={a.invoice} value={a.invoice} testid="inspector-invoice" label="invoice" /></>}
          {a.payment_hash && <><dt>Payment hash</dt><Hash key={a.payment_hash} value={a.payment_hash} testid="inspector-payment-hash" label="payment hash" /></>}
        </dl>
      </div>
    </section>
  );
}
