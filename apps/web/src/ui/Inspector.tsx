import { useEffect, useRef, useState } from 'react';
import { DEFAULT_THRESHOLDS, decodePng, fromBase64, TILE_SIZE, type FrameRefs, type RgbaImage } from '@framemesh/protocol';
import { formatCkb, formatMetric as n, formatMs, shortHex, workerLabel } from '../format.ts';
import { useJobSession } from '../session.tsx';
import { useFrameCheck } from '../verify/index.ts';
import { CopyButton } from './CopyButton.tsx';
import { CloseIcon } from './icons.tsx';
import { cropRgba, isEscape, paidResult, sha256Matches, shownAttempt } from './inspector.ts';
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
      <figure><Canvas rgba={tiles?.ref ?? null} testid="tile-ref" /><figcaption>Secret reference tile</figcaption></figure>
      <figure><Canvas rgba={tiles?.crop ?? null} testid="tile-crop" /><figcaption>Worker's frame, same crop</figcaption></figure>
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
function Metric({ label, value, min, testid }: { label: string; value: number | null | undefined; min: number; testid: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span data-testid={testid} className={value != null && value < min ? 'bad' : undefined}>{n(value)}</span>
        <span className="threshold">passes from {min.toFixed(2)}</span>
      </dd>
    </>
  );
}

const Verdict = ({ value }: { value: string }) => <Status value={value} tone={value === 'PASS' ? 'ok' : 'danger'} />;

export function Inspector() {
  const { view, selectedK, select } = useJobSession();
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
  const sha = !a.preimage ? 'not paid yet' : shaOk === null ? '…' : shaOk ? 'SHA-256 match ✓' : 'SHA-256 mismatch ✗';
  const th = DEFAULT_THRESHOLDS;
  const verdictError = !r && check?.error ? `cannot verify: ${check.error}` : null;
  return (
    <section
      className="panel inspector"
      data-testid="inspector"
      data-status={view.status ?? ''}
      onKeyDown={(e) => isEscape(e) && close()}
    >
      <div className="inspector-head">
        <h2>Frame {selectedK}</h2>
        <button type="button" className="icon-button" data-testid="inspector-close" aria-label="Close" title="Close (Esc)" onClick={close}><CloseIcon /></button>
      </div>
      {list.length > 1 && (
        <div className="segmented attempts" role="group" aria-label="Attempt">
          {list.map((x, j) => (
            <button key={j} type="button" aria-pressed={j === i} data-testid={`inspector-attempt-${j}`} onClick={() => setPicked(j)}>
              #{j + 1} {workerLabel(x.worker)}
            </button>
          ))}
        </div>
      )}
      <h3>Payment</h3>
      <dl className="num">
        <dt>Worker</dt><dd data-testid="inspector-worker">{workerLabel(a.worker)}</dd>
        <dt>Invoice</dt>{a.invoice ? <LongValue key={a.invoice} value={a.invoice} testid="inspector-invoice" label="Invoice" head={12} /> : <dd data-testid="inspector-invoice">—</dd>}
        <dt>Payment hash</dt>{a.payment_hash ? <LongValue key={a.payment_hash} value={a.payment_hash} testid="inspector-payment-hash" label="Payment hash" /> : <dd data-testid="inspector-payment-hash">—</dd>}
        <dt>Preimage</dt>{a.preimage ? <LongValue key={a.preimage} value={a.preimage} testid="inspector-preimage" label="Preimage" /> : <dd data-testid="inspector-preimage">not paid yet</dd>}
        <dt>SHA-256 check</dt><dd data-testid="inspector-sha-match" className={shaOk === false ? 'bad' : undefined}>{sha}</dd>
        <dt>Payment time</dt><dd data-testid="inspector-payment-ms">{a.payment_ms == null ? '—' : `${formatMs(a.payment_ms)} ms`}</dd>
      </dl>
      <h3>Verification</h3>
      <dl className="num">
        <Metric label="SSIM" value={r ? r.ssim : a.ssim} min={th.ssim_min} testid="inspector-ssim" />
        <Metric label="Tile score" value={r ? r.tile_score : a.tile_score} min={th.tile_ssim_min} testid="inspector-tile-score" />
        <Metric label="Laplace ratio" value={r ? r.laplace_ratio : a.laplace_ratio} min={th.laplace_ratio_min} testid="inspector-laplace" />
        <dt>Browser verdict</dt>
        <dd data-testid="inspector-verdict" className={verdictError ? 'bad' : undefined}>{r ? <Verdict value={r.verdict} /> : (verdictError ?? '—')}</dd>
        <dt>Server verdict</dt>
        <dd data-testid="inspector-server-verdict">{a.verdict ? <Verdict value={a.verdict} /> : '—'}</dd>
      </dl>
      <p className="metric-note">
        SSIM compares the whole frame with a low-resolution reference. Tile score and Laplace ratio check one
        secret {TILE_SIZE}×{TILE_SIZE} tile at full quality: likeness and sharpness.
      </p>
      {a.cb && (
        <>
          <h3>Circuit breaker</h3>
          <dl className="num">
            <dt>Reason</dt><dd data-testid="inspector-cb">{`${a.cb.reason} (loss ${formatCkb(a.cb.loss)} CKB)`}</dd>
          </dl>
        </>
      )}
      {r?.verdict === 'TILE_FAIL' && r.png && check?.refs && <Tiles refs={check.refs} png={r.png} />}
    </section>
  );
}
