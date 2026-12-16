import { useRef, useState } from 'react';
import { DEMO_SCENES, type DemoSceneId } from '@framemesh/protocol';
import { createJob, MAX_BLEND_MB, sceneBody, uploadBody, validateBlend } from '../api.ts';
import { navigate } from '../nav.tsx';
import { useNetwork } from '../network.tsx';
import { addRender } from '../renders-history.ts';
import { renderHref } from '../routes.ts';
import { StandOffline } from './StandOffline.tsx';
import './new-render.css';

export function NewRender() {
  const { down } = useNetwork();
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const run = async (scene: DemoSceneId | 'upload', body: object | FormData) => {
    setApiError(null);
    setBusy(true);
    try {
      const r = await createJob(body);
      addRender(localStorage, { job_id: r.job_id, scene, created_at: new Date().toISOString() });
      navigate(renderHref(r.job_id));
    } catch (e) {
      setApiError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    const bad = validateBlend(file);
    if (fileRef.current) fileRef.current.value = '';
    if (bad) return setApiError(bad);
    void run('upload', uploadBody(file));
  };

  return (
    <main className="page page-new-render" data-testid="page-new-render">
      <h1>New render</h1>
      {down ? (
        <StandOffline />
      ) : (
        <section className="panel scene-picker" data-testid="scene-picker">
          <h2>Scene</h2>
          <div className="scenes">
            {DEMO_SCENES.map((s) => (
              <button key={s.scene_id} type="button" data-testid={`scene-${s.scene_id}`} disabled={busy} onClick={() => void run(s.scene_id, sceneBody(s.scene_id))}>
                {s.title}
              </button>
            ))}
          </div>
          <label className="upload">
            Upload custom .blend (max {MAX_BLEND_MB} MB){' '}
            <input ref={fileRef} type="file" accept=".blend" data-testid="upload-blend" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} />
          </label>
          {apiError && <p className="err" role="alert" data-testid="job-error">{apiError}</p>}
        </section>
      )}
    </main>
  );
}
