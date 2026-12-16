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
import { StandOffline } from './StandOffline.tsx';
import './new-render.css';

export function NewRender() {
  const { down, network } = useNetwork();
  const [busy, setBusy] = useState<DemoSceneId | 'upload' | null>(null); // что стартует сейчас
  const [apiError, setApiError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const fee = maxFeePpm(network);
  const est = estimate(DEFAULT_JOB_FRAMES, DEFAULT_PRICE_PER_FRAME, fee ?? 0);
  const balance = artistChannel(network).balance;
  const feeNote = fee === null ? ' plus Hub fee' : '';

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
        <section className="panel scene-picker" data-testid="scene-picker">
          <h2>Scene</h2>
          <p data-testid="balance-note">
            {!network ? 'Channel balance: waiting for network info…' : balance === null ? null : balance >= est ? 'Channel balance covers this render.' : 'Channel balance is lower than this estimate. At the default price the job stops when the channel runs out; the unspent remainder stays in the channel.'}
            {balance !== null && <> Artist channel: {formatCkb(balance)} CKB.</>}
            {' '}The stand sets the actual frame price; you see it in the payments on the job page.
          </p>
          <div className="scenes">
            {DEMO_SCENES.map((s) => (
              <article key={s.scene_id} className="scene-card" data-testid={`card-${s.scene_id}`}>
                <h3>{s.title}</h3>
                <p>{DEFAULT_JOB_FRAMES} frames, {s.res.width}×{s.res.height}, {s.spp} spp</p>
                <p>{formatCkb(DEFAULT_PRICE_PER_FRAME)} CKB per frame at the default price</p>
                <p className="num">Up to {formatCkb(est)} CKB{feeNote}</p>
                <button type="button" data-testid={`scene-${s.scene_id}`} disabled={busy !== null} onClick={() => void run(s.scene_id, sceneBody(s.scene_id))}>
                  {busy === s.scene_id ? 'Starting…' : 'Start render'}
                </button>
              </article>
            ))}
          </div>
          <div className="upload" data-testid="upload-card">
            <h3>Your own scene</h3>
            <p>A packed .blend, up to {MAX_BLEND_MB} MB. Scripts inside the file are not executed.</p>
            <input ref={fileRef} type="file" accept=".blend" data-testid="upload-blend" disabled={busy !== null} onChange={(e) => pick(e.target.files?.[0])} />
            {file && (
              <>
                <p data-testid="upload-file">{file.name}, {formatSize(file.size)}. {DEFAULT_JOB_FRAMES} frames, up to {formatCkb(est)} CKB{feeNote}.</p>
                <button type="button" data-testid="upload-start" disabled={busy !== null} onClick={() => void run('upload', uploadBody(file))}>
                  {busy === 'upload' ? 'Uploading…' : 'Start render'}
                </button>{' '}
                <button type="button" disabled={busy !== null} onClick={() => { setFile(null); fileRef.current?.click(); }}>Choose another file</button>
              </>
            )}
          </div>
          {apiError && <p className="err" role="alert" data-testid="job-error">{apiError}</p>}
          <p>
            The stand renders one job at a time. If it is busy, your render waits in the queue; position and ETA are on the job page.{' '}
            <a href={replayHref()}>Watch a recorded run</a>
          </p>
        </section>
      )}
    </main>
  );
}
