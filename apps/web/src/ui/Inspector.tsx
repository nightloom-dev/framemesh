import { useEffect, useRef, useState } from 'react';
import { DEFAULT_THRESHOLDS, decodePng, fromBase64, TILE_SIZE, type FrameRefs, type RgbaImage } from '@framemesh/protocol';
import { formatCkb, formatMetric as n, formatMs, formatPaid, shortHex, workerLabel } from '../format.ts';
import { useJobSession } from '../session.tsx';
import { useFrameCheck } from '../verify/index.ts';
import { cellState } from '../verify/logic.ts';
import { CopyButton } from './CopyButton.tsx';
import { CloseIcon } from './icons.tsx';
import { attemptNote, checksSummary, cropRgba, frameChecks, isEscape, paidResult, sha256Matches, shownAttempt } from './inspector.ts';
import { Status } from './Status.tsx';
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

/** Эталонный тайл и кроп расшифрованного кадра в (x, y); только при TILE_FAIL. */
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

/**
 * Длинное значение: сокращено серединой, клик раскрывает и сворачивает; полное — в title/data-full; рядом Copy.
 * Имя кнопки — само значение (без aria-label): экранный диктор читает его, а состояние берёт из aria-expanded.
 */
function LongValue({ value, testid, label, head = 10 }: { value: string; testid: string; label: string; head?: number }) {
  const [full, setFull] = useState(false);
  return (
    <dd data-testid={testid} title={value} data-full={value}>
      <button type="button" className="long-text" aria-expanded={full} onClick={() => setFull(!full)}>
        {full ? value : shortHex(value, head, 6)}
      </button>
      <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
    </dd>
  );
}

/** Метрика и её порог рядом: значение ниже порога — цветом отказа. */
function Metric({ label, value, min, testid, bar }: { label?: string; value: number | null | undefined; min: number; testid: string; bar?: boolean }) {
  return (
    <span className="metric">
      {label && <span className="muted">{label} </span>}
      <span data-testid={testid} className={value != null && value < min ? 'bad' : undefined}>{n(value)}</span>
      <span className="threshold"> from {min.toFixed(2)}</span>
      {bar && (
        <span className="bar" aria-hidden="true" data-fail={value != null && value < min ? 'true' : undefined}>
          <i style={{ width: `${Math.round(Math.min(1, Math.max(0, value ?? 0)) * 100)}%` }} />
          <b style={{ left: `${Math.round(min * 100)}%` }} />
        </span>
      )}
    </span>
  );
}

const MARK = { pass: '✓', fail: '✗', skip: '–' } as const;
const PILL = { assigned: 'rendering', encrypted: 'encrypted', paid: 'paid', verified: 'verified', failed: 'failed' } as const;
const PILL_TONE = { assigned: 'active', encrypted: 'active', paid: 'warn', verified: 'ok', failed: 'danger' } as const;

const Verdict = ({ value }: { value: string }) => <Status value={value} tone={value === 'PASS' ? 'ok' : 'danger'} />;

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

  // кадр выбран, а попытки у него ещё нет (страница рисует Inspector только с выбранным кадром)
  if (!a || selectedK === null) {
    return (
      <section className="panel inspector" data-testid="inspector" data-status={view.status ?? ''}>
        <h2>Inspector</h2>
        <p>Select a frame in the timeline.</p>
      </section>
    );
  }
  const close = () => {
    select(null);
    // фокус не теряется в body: возвращаем на ячейку кадра в таймлайне
    document.querySelector<HTMLElement>(`[data-testid="frame-${selectedK}"]`)?.focus();
  };
  const r = paidResult(a, check?.result);
  const verdict = r?.verdict ?? a.verdict;
  const checks = frameChecks(verdict, shaOk, !!a.preimage);
  const note = attemptNote(list, i);
  const state = cellState(a, r?.verdict);
  const sha = !a.preimage ? 'not paid yet' : shaOk === null ? '…' : shaOk ? 'SHA-256 match ✓' : 'SHA-256 mismatch ✗';
  const th = DEFAULT_THRESHOLDS;
  const verdictError = !r && check?.error ? `cannot verify: ${check.error}` : null;
  const fee = a.fee;
  return (
    <section
      className="panel inspector"
      data-testid="inspector"
      data-status={view.status ?? ''}
      onKeyDown={(e) => isEscape(e) && close()}
    >
      <div className="inspector-head">
        <h2>F{selectedK}</h2>
        <Status value={PILL[state]} tone={PILL_TONE[state]} testid="inspector-state" />
        <button type="button" className="icon-button" data-testid="inspector-close" aria-label="Close" title="Close (Esc)" onClick={close}><CloseIcon /></button>
      </div>
      <p className="inspector-sub num muted">
        <span data-testid="inspector-worker">{workerLabel(a.worker)}</span>
        {list.length > 1 && <> · attempt {i + 1} of {list.length}</>}
      </p>
      {note && (
        <p className="inspector-note" data-testid="inspector-note">
          <span>{note.text}</span>
          <button type="button" className="small" onClick={() => setPicked(note.target)}>{note.button}</button>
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
      <details className="fold" open data-testid="inspector-checks">
        <summary><span>Checks</span><span className="num muted">{checksSummary(checks)}</span></summary>
        <ul className="checks">
          {checks.map((c) => (
            <li key={c.id} data-check={c.id} data-state={c.state}>
              <span className="mark" aria-label={c.state}>{MARK[c.state]}</span>
              <span className="check-name">{c.name}</span>
              <span className="check-val num">
                {c.id === 'sha' && <span data-testid="inspector-sha-match" className={shaOk === false ? 'bad' : undefined}>{sha}</span>}
                {c.id === 'gcm' && (c.state === 'skip' ? c.note : c.state === 'pass' ? 'OK' : <span className="bad">authentication failed</span>)}
                {c.id === 'ssim' && <Metric value={r ? r.ssim : a.ssim} min={th.ssim_min} testid="inspector-ssim" bar />}
                {c.id === 'tile' && (
                  <>
                    <Metric label="SSIM" value={r ? r.tile_score : a.tile_score} min={th.tile_ssim_min} testid="inspector-tile-score" bar />
                    <Metric label="sharpness" value={r ? r.laplace_ratio : a.laplace_ratio} min={th.laplace_ratio_min} testid="inspector-laplace" />
                  </>
                )}
                {c.state === 'skip' && c.id !== 'gcm' && <span className="muted"> {c.note}</span>}
              </span>
            </li>
          ))}
        </ul>
        <dl className="num">
          <dt>Browser verdict</dt>
          <dd data-testid="inspector-verdict" className={verdictError ? 'bad' : undefined}>{r ? <Verdict value={r.verdict} /> : (verdictError ?? '—')}</dd>
          <dt>Server verdict</dt>
          <dd data-testid="inspector-server-verdict">{a.verdict ? <Verdict value={a.verdict} /> : '—'}</dd>
          {a.cb && <><dt>Circuit breaker</dt><dd data-testid="inspector-cb">{`${a.cb.reason} (loss ${formatCkb(a.cb.loss)} CKB)`}</dd></>}
        </dl>
        <p className="metric-note">
          SSIM compares the whole frame with a low-resolution reference. The secret {TILE_SIZE}×{TILE_SIZE} tile is
          checked at full quality: likeness and sharpness.
        </p>
        {r?.verdict === 'TILE_FAIL' && r.png && check?.refs && <Tiles refs={check.refs} png={r.png} />}
      </details>
      <details className="fold" open>
        <summary><span>Payment</span><span className="num muted">{a.preimage ? `${formatPaid(price, fee)} CKB` : 'not paid yet'}</span></summary>
        <dl className="num">
          <dt>Artist pays</dt><dd data-testid="inspector-artist-pays">{price == null ? '—' : `${formatPaid(price, fee)} CKB`}</dd>
          <dt>Hub fee</dt><dd data-testid="inspector-fee">{fee == null ? '—' : `${formatCkb(fee)} CKB`}</dd>
          <dt>{workerLabel(a.worker)} receives</dt><dd data-testid="inspector-worker-gets">{price == null ? '—' : `${formatCkb(price)} CKB`}</dd>
          <dt>Settled</dt><dd data-testid="inspector-payment-ms">{a.payment_ms == null ? '—' : `${formatMs(a.payment_ms)} ms`}</dd>
          <dt>Invoice</dt>{a.invoice ? <LongValue key={a.invoice} value={a.invoice} testid="inspector-invoice" label="Invoice" head={12} /> : <dd data-testid="inspector-invoice">—</dd>}
          <dt>Payment hash</dt>{a.payment_hash ? <LongValue key={a.payment_hash} value={a.payment_hash} testid="inspector-payment-hash" label="Payment hash" /> : <dd data-testid="inspector-payment-hash">—</dd>}
          <dt>Preimage (AES key)</dt>{a.preimage ? <LongValue key={a.preimage} value={a.preimage} testid="inspector-preimage" label="Preimage" /> : <dd data-testid="inspector-preimage">not paid yet</dd>}
          <dt>SHA-256 of the preimage</dt><dd>{sha}</dd>
        </dl>
      </details>
    </section>
  );
}
