import { useRef, useState } from 'react';
import { DEMO_SCENES, type CreateJobResponse, type DemoSceneId } from '@framemesh/protocol';
import { createJob, MAX_BLEND_MB, sceneBody, uploadBody, validateBlend } from '../api.ts';
import { useJobSession } from '../session.tsx';
import './scene-picker.css';

export function ScenePicker() {
  const { view, mode, error, networkDown, jobNotFound, startLive, resetJob, startReplay } = useJobSession();
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateJobResponse | null>(null);
  const off = networkDown ? 'Coordinator is unreachable' : undefined;
  const fileRef = useRef<HTMLInputElement>(null);

  const run = async (body: object | FormData) => {
    setApiError(null);
    setBusy(true);
    try {
      const r = await createJob(body);
      setCreated(r);
      startLive(r.job_id);
    } catch (e) {
      setApiError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const pick = (id: DemoSceneId) => (mode === 'replay' ? startReplay() : void run(sceneBody(id)));
  const upload = (file: File | undefined) => {
    if (!file) return;
    const bad = validateBlend(file);
    if (fileRef.current) fileRef.current.value = '';
    if (bad) return setApiError(bad);
    void run(uploadBody(file));
  };

  const queued = view.status === 'queued' || (created?.status === 'queued' && view.status === null);
  const position = view.position ?? created?.position;
  const eta = view.eta_s ?? created?.eta_s;

  return (
    <section className="panel area-scene-picker scene-picker" data-testid="scene-picker" data-status={view.status ?? ''}>
      <h2>Scene</h2>
      <div className="scenes">
        {DEMO_SCENES.map((s) => (
          <button key={s.scene_id} type="button" data-testid={`scene-${s.scene_id}`} disabled={busy || networkDown} title={off} onClick={() => pick(s.scene_id)}>
            {s.title}
          </button>
        ))}
      </div>
      <label className="upload">
        Upload custom .blend (max {MAX_BLEND_MB} MB){' '}
        <input ref={fileRef} type="file" accept=".blend" data-testid="upload-blend" disabled={busy || mode === 'replay' || networkDown} title={mode === 'replay' ? 'Not available in Replay' : off} onChange={(e) => upload(e.target.files?.[0])} />
      </label>
      {queued && (
        <p data-testid="queue-info">
          Queued{position != null && <> — position <span className="num">{position}</span></>}
          {eta != null && <>, ETA <span className="num">{eta}</span> s</>}{' '}
          <a data-testid="watch-replay" href="?mode=replay">Watch Replay</a>
        </p>
      )}
      {apiError && <p className="err" role="alert" data-testid="job-error">{apiError}</p>}
      {error && <p className="err" role="alert" data-testid="session-error">{error}</p>}
      {jobNotFound && <button type="button" data-testid="job-reset" onClick={resetJob}>Start a new job</button>}
    </section>
  );
}
