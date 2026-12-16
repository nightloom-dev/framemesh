import { useRef, useState } from 'react';
import { DEFAULT_JOB_FRAMES, DEFAULT_PRICE_PER_FRAME, DEMO_SCENES, type DemoSceneId } from '@framemesh/protocol';
import { createJob, MAX_BLEND_MB, sceneBody, uploadBody, validateBlend } from '../api.ts';
import { formatCkb, formatSize } from '../format.ts';
import { navigate } from '../nav.tsx';
import { useNetwork } from '../network.tsx';
import { addRender } from '../renders-history.ts';
import { renderHref, replayHref } from '../routes.ts';
import { artistChannel } from '../ui/channel.ts';
import { estimate, maxFeePpm } from '../ui/estimate.ts';
import { UploadIcon } from '../ui/icons.tsx';
import { scenePreview } from './renders.ts';
import { StandOffline } from './StandOffline.tsx';
import './new-render.css';

export function NewRender() {
  const { down, network } = useNetwork();
  const [busy, setBusy] = useState<DemoSceneId | 'upload' | null>(null); // что стартует сейчас
  const [apiError, setApiError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false); // файл тянут над зоной загрузки
  const fileRef = useRef<HTMLInputElement>(null);

  const fee = maxFeePpm(network);
  const est = estimate(DEFAULT_JOB_FRAMES, DEFAULT_PRICE_PER_FRAME, fee ?? 0);
  const balance = artistChannel(network).balance;

  const run = async (scene: DemoSceneId | 'upload', body: object | FormData) => {
    setApiError(null);
    setBusy(scene);
    try {
      const r = await createJob(body);
      addRender(localStorage, { job_id: r.job_id, scene, created_at: new Date().toISOString() });
      navigate(renderHref(r.job_id));
    } catch (e) {
      setApiError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    const bad = validateBlend(f);
    if (fileRef.current) fileRef.current.value = '';
    setFile(bad ? null : f);
    setApiError(bad);
  };

  return (
    <main className="page page-new-render" data-testid="page-new-render">
      <h1>New render</h1>
      {down ? (
        <StandOffline />
      ) : (
        <div className="scene-picker" data-testid="scene-picker">
          <p className="price num">
            {DEFAULT_JOB_FRAMES} frames at {formatCkb(DEFAULT_PRICE_PER_FRAME)} CKB each: up to {formatCkb(est)} CKB{fee === null ? ' plus the Hub fee' : ' with the Hub fee'}.
            The stand sets the actual price; what a render does not spend stays in the channel.
          </p>
          <p className={`balance num${balance !== null && balance < est ? ' low' : ''}`} data-testid="balance-note">
            {!network ? 'Waiting for the channel balance…' : balance === null ? 'The stand reports no Artist channel.' : (
              <>Artist channel: {formatCkb(balance)} CKB{balance >= est ? ', enough for this render.' : '. That is less than the estimate: the job stops when the channel runs out.'}</>
            )}
          </p>
          <section>
            <h2>Demo scenes</h2>
            <div className="scenes">
              {DEMO_SCENES.map((s) => (
                <article key={s.scene_id} className="scene-card" data-testid={`card-${s.scene_id}`}>
                  <img src={scenePreview(s.scene_id)} alt="" width={s.res.width} height={s.res.height} />
                  <div className="scene-body">
                    <h3>{s.title}</h3>
                    <p className="num">{s.res.width}×{s.res.height}, {s.spp} samples</p>
                    <button type="button" data-testid={`scene-${s.scene_id}`} disabled={busy !== null} onClick={() => void run(s.scene_id, sceneBody(s.scene_id))}>
                      {busy === s.scene_id ? 'Starting…' : 'Start render'}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
          <section className="upload" data-testid="upload-card">
            <h2>Your own scene</h2>
            <label
              className="dropzone"
              data-over={over ? 'true' : undefined}
              onDragOver={(e) => { e.preventDefault(); setOver(true); }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
              onDrop={(e) => { e.preventDefault(); setOver(false); if (busy === null) pick(e.dataTransfer.files[0]); }}
            >
              <input ref={fileRef} className="sr-only" type="file" accept=".blend" data-testid="upload-blend" disabled={busy !== null} onChange={(e) => pick(e.target.files?.[0])} />
              <UploadIcon />
              <span><strong>Choose a .blend</strong> or drop it here</span>
              <span className="muted">Packed file, up to {MAX_BLEND_MB} MB. Scripts inside it are not executed.</span>
            </label>
            {file && (
              <p className="picked">
                <span className="num" data-testid="upload-file">{file.name}, {formatSize(file.size)}</span>
                <button type="button" data-testid="upload-start" disabled={busy !== null} onClick={() => void run('upload', uploadBody(file))}>
                  {busy === 'upload' ? 'Uploading…' : 'Start render'}
                </button>
                <button type="button" disabled={busy !== null} onClick={() => setFile(null)}>Remove</button>
              </p>
            )}
          </section>
          {apiError && <p className="err" role="alert" data-testid="job-error">{apiError}</p>}
          <p className="muted queue-note">
            The stand renders one job at a time; a busy stand puts yours in the queue. <a href={replayHref()}>Watch a recorded run</a>
          </p>
        </div>
      )}
    </main>
  );
}
