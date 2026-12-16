import { useEffect, useRef, useState } from 'react';
import { DEFAULT_THRESHOLDS, decodePng, fromBase64, TILE_SIZE, type FrameRefs, type RgbaImage } from '@framemesh/protocol';
import { formatCkb, formatMetric as n, shortHex, workerLabel } from '../format.ts';
import { useJobSession } from '../session.tsx';
import { useFrameCheck } from '../verify/index.ts';
import { cropRgba, isEscape, paidResult, sha256Matches, shownAttempt } from './inspector.ts';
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

/** Длинное значение: сокращено серединой, полное — в title/data-full; Copy и Show full. */
function LongValue({ value, testid, head = 10, className }: { value: string; testid: string; head?: number; className?: string }) {
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard;
  return (
    <dd data-testid={testid} className={className} title={value} data-full={value}>
      <span className="long-text">{full ? value : shortHex(value, head, 6)}</span>
      <span className="long-actions">
        {canCopy && (
          <button type="button" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        )}
        <button type="button" aria-pressed={full} onClick={() => setFull(!full)}>{full ? 'Hide' : 'Show full'}</button>
      </span>
    </dd>
  );
}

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

  // ponytail: без кадра — только подсказка в корне (ac-29 ждёт inspector видимым); раскладку решает ykp.46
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
  const sha = !a.preimage ? 'not paid yet' : shaOk === null ? '...' : shaOk ? 'SHA-256 match ✓' : 'SHA-256 mismatch ✗';
  const th = DEFAULT_THRESHOLDS;
  return (
    <section
      className="panel inspector"
      data-testid="inspector"
      data-status={view.status ?? ''}
      onKeyDown={(e) => isEscape(e) && close()}
    >
      <div className="inspector-head">
        <h2>Inspector - frame {selectedK}</h2>
        <button type="button" data-testid="inspector-close" onClick={close}>Close</button>
      </div>
      {list.length > 1 && (
        <div className="attempts">
          {list.map((x, j) => (
            <button key={j} type="button" aria-pressed={j === i} data-testid={`inspector-attempt-${j}`} onClick={() => setPicked(j)}>
              #{j + 1} {workerLabel(x.worker)}
            </button>
          ))}
        </div>
      )}
      <h3>Payment</h3>
      <dl className="num">
        <dt>Invoice</dt>{a.invoice ? <LongValue key={a.invoice} value={a.invoice} testid="inspector-invoice" head={12} /> : <dd data-testid="inspector-invoice">—</dd>}
        <dt>Payment hash</dt>{a.payment_hash ? <LongValue key={a.payment_hash} value={a.payment_hash} testid="inspector-payment-hash" /> : <dd data-testid="inspector-payment-hash">—</dd>}
        <dt>Preimage</dt>{a.preimage ? <LongValue key={a.preimage} value={a.preimage} testid="inspector-preimage" /> : <dd data-testid="inspector-preimage">not paid yet</dd>}
        <dt>SHA-256 check</dt><dd data-testid="inspector-sha-match" className={shaOk === null ? '' : shaOk ? 'ok' : 'bad'}>{sha}</dd>
        <dt>Payment time, ms</dt><dd data-testid="inspector-payment-ms">{a.payment_ms ?? '-'}</dd>
      </dl>
      <h3>Verification</h3>
      <dl className="num">
        <dt>SSIM</dt><dd data-testid="inspector-ssim">{n(r ? r.ssim : a.ssim)}</dd>
        <dt>Tile score</dt><dd data-testid="inspector-tile-score">{n(r ? r.tile_score : a.tile_score)}</dd>
        <dt>Laplace ratio</dt><dd data-testid="inspector-laplace">{n(r ? r.laplace_ratio : a.laplace_ratio)}</dd>
        <dt>Browser verdict</dt><dd data-testid="inspector-verdict">{r?.verdict ?? (check?.error ? `cannot verify: ${check.error}` : '-')}</dd>
        <dt>Server verdict</dt><dd data-testid="inspector-server-verdict">{a.verdict ?? '-'}</dd>
      </dl>
      <ul className="metric-help">
        <li>SSIM: similarity to the low-resolution reference; passes from {th.ssim_min}.</li>
        <li>Tile score: the secret {TILE_SIZE}x{TILE_SIZE} tile at full quality; passes from {th.tile_ssim_min}.</li>
        <li>Laplace ratio: sharpness of the tile against the reference; passes from {th.laplace_ratio_min}.</li>
      </ul>
      <h3>Worker</h3>
      <dl className="num">
        <dt>Worker</dt><dd data-testid="inspector-worker">{workerLabel(a.worker)}</dd>
      </dl>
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
