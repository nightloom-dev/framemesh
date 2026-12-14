import { useEffect, useRef, useState } from 'react';
import { decodePng, fromBase64, TILE_SIZE, type FrameRefs, type RgbaImage } from '@framemesh/protocol';
import { formatCkb, formatMetric as n, workerLabel } from '../format.ts';
import { useJobSession } from '../session.tsx';
import { useFrameCheck } from '../verify/index.ts';
import { cropRgba, paidResult, sha256Matches, shownAttempt } from './inspector.ts';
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
      <figure><Canvas rgba={tiles?.ref ?? null} testid="tile-ref" /><figcaption>Reference tile</figcaption></figure>
      <figure><Canvas rgba={tiles?.crop ?? null} testid="tile-crop" /><figcaption>Decrypted frame crop</figcaption></figure>
    </div>
  );
}

export function Inspector() {
  const { view, selectedK } = useJobSession();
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

  const r = paidResult(a, check?.result);
  const sha = !a?.preimage ? 'not paid yet' : shaOk === null ? '...' : shaOk ? 'SHA-256 match ✓' : 'SHA-256 mismatch ✗';
  return (
    <section className="panel area-inspector inspector" data-testid="inspector" data-status={view.status ?? ''}>
      <h2>Inspector{selectedK !== null && ` - frame ${selectedK}`}</h2>
      {!a || selectedK === null ? (
        <p>Select a frame in the timeline.</p>
      ) : (
        <>
          {list.length > 1 && (
            <div className="attempts">
              {list.map((x, j) => (
                <button key={j} type="button" aria-pressed={j === i} data-testid={`inspector-attempt-${j}`} onClick={() => setPicked(j)}>
                  #{j + 1} {workerLabel(x.worker)}
                </button>
              ))}
            </div>
          )}
          <dl className="num">
            <dt>Invoice</dt><dd data-testid="inspector-invoice">{a.invoice ?? '-'}</dd>
            <dt>payment_hash</dt><dd data-testid="inspector-payment-hash">{a.payment_hash ?? '-'}</dd>
            <dt>preimage</dt><dd data-testid="inspector-preimage">{a.preimage ?? 'not paid yet'}</dd>
            <dt>SHA-256</dt><dd data-testid="inspector-sha-match" className={shaOk === null ? '' : shaOk ? 'ok' : 'bad'}>{sha}</dd>
            <dt>Payment, ms</dt><dd data-testid="inspector-payment-ms">{a.payment_ms ?? '-'}</dd>
            <dt>SSIM</dt><dd data-testid="inspector-ssim">{n(r ? r.ssim : a.ssim)}</dd>
            <dt>Tile score</dt><dd data-testid="inspector-tile-score">{n(r ? r.tile_score : a.tile_score)}</dd>
            <dt>Laplace ratio</dt><dd data-testid="inspector-laplace">{n(r ? r.laplace_ratio : a.laplace_ratio)}</dd>
            <dt>Worker</dt><dd data-testid="inspector-worker">{workerLabel(a.worker)}</dd>
            <dt>Browser verdict</dt><dd data-testid="inspector-verdict">{r?.verdict ?? (check?.error ? `cannot verify: ${check.error}` : '-')}</dd>
            <dt>Server verdict</dt><dd data-testid="inspector-server-verdict">{a.verdict ?? '-'}</dd>
            <dt>Circuit breaker</dt><dd data-testid="inspector-cb">{a.cb ? `${a.cb.reason} (loss ${formatCkb(a.cb.loss)} CKB)` : '-'}</dd>
          </dl>
          {r?.verdict === 'TILE_FAIL' && r.png && check?.refs && <Tiles refs={check.refs} png={r.png} />}
        </>
      )}
    </section>
  );
}
