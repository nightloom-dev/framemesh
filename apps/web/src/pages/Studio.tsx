import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_JOB_FRAMES, DEFAULT_PRICE_PER_FRAME, DEMO_SCENES, type DemoSceneId } from '@framemesh/protocol';
import { createJob, MAX_BLEND_MB, sceneBody, uploadBody, validateBlend } from '../api.ts';
import { formatCkb, formatSize } from '../format.ts';
import { navigate } from '../nav.tsx';
import { useNetwork } from '../network.tsx';
import { addRender, setTrips } from '../renders-history.ts';
import { renderHref, replayHref, type Route } from '../routes.ts';
import { JobSessionProvider, useJobSession, type SessionParams } from '../session.tsx';
import { parseSpeed } from '../session-logic.ts';
import { artistChannel } from '../ui/channel.ts';
import { CbBanner } from '../ui/CbBanner.tsx';
import { pageState } from '../ui/controls.ts';
import { estimate, maxFeePpm } from '../ui/estimate.ts';
import { UploadIcon } from '../ui/icons.tsx';
import { Inspector } from '../ui/Inspector.tsx';
import { JobControls, JobTitle } from '../ui/JobControls.tsx';
import { JobOutput } from '../ui/JobOutput.tsx';
import { Notice } from '../ui/Notice.tsx';
import { PaymentLog } from '../ui/PaymentLog.tsx';
import { Timeline } from '../ui/Timeline.tsx';
import { Workers } from '../ui/Workers.tsx';
import { scenePreview } from './renders.ts';
import { StandOffline } from './StandOffline.tsx';
import './studio.css';

/** A centre block without its own panel (hint, queue, error): a panel on the floor like the rest. */
const Block = ({ children }: { children: ReactNode }) => <div className="studio-block">{children}</div>;

/** Three columns from 1180 px (288 / centre / 336), stacked when narrower. No column, no space for it. Columns and centre blocks are panels with a seam between them. */
function Frame({ left, center, right, mode }: { left?: ReactNode; center: ReactNode; right?: ReactNode; mode: string }) {
  return (
    <main className="studio" data-testid="page-studio" data-mode={mode} data-cols={1 + (left ? 1 : 0) + (right ? 1 : 0)}>
      {left && <aside className="studio-left" aria-label="Render setup">{left}</aside>}
      <div className="studio-center">{center}</div>
      {right && <aside className="studio-right" aria-label="Frame details">{right}</aside>}
    </main>
  );
}

type Source = { scene: DemoSceneId } | { file: File };

/** `/studio`: scene or .blend, read-only settings, "Render over Fiber" as the screen's main button, recording. */
function NewRender() {
  const { down, network } = useNetwork();
  const [source, setSource] = useState<Source>({ scene: DEMO_SCENES[0]!.scene_id });
  const [busy, setBusy] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  if (down && !network) return <Frame mode="new" center={<Block><StandOffline /></Block>} />;

  const fee = maxFeePpm(network);
  const est = estimate(DEFAULT_JOB_FRAMES, DEFAULT_PRICE_PER_FRAME, fee ?? 0);
  const balance = artistChannel(network).balance;
  const low = balance !== null && balance < est;
  const scene = 'scene' in source ? DEMO_SCENES.find((s) => s.scene_id === source.scene) : undefined;

  const start = async () => {
    setApiError(null);
    setBusy(true);
    try {
      const r = await createJob('scene' in source ? sceneBody(source.scene) : uploadBody(source.file));
      addRender(localStorage, { job_id: r.job_id, scene: 'scene' in source ? source.scene : 'upload', created_at: new Date().toISOString() });
      navigate(renderHref(r.job_id));
    } catch (e) {
      setApiError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    const bad = validateBlend(f);
    if (fileRef.current) fileRef.current.value = '';
    if (!bad) setSource({ file: f });
    setApiError(bad);
  };

  const left = (
    <>
      <section data-testid="scene-picker">
        <h2>Scene</h2>
        <div className="scene-list">
          {DEMO_SCENES.map((s) => (
            <button key={s.scene_id} type="button" className={'scene' in source && source.scene === s.scene_id ? 'inset' : 'raised'} data-testid={`scene-${s.scene_id}`} aria-pressed={'scene' in source && source.scene === s.scene_id} disabled={busy} onClick={() => setSource({ scene: s.scene_id })}>
              <img src={scenePreview(s.scene_id)} alt="" width={48} height={27} />
              <span>{s.title}</span>
            </button>
          ))}
        </div>
        <label className="upload raised" data-testid="upload-card">
          <UploadIcon /> Upload .blend <span className="muted">up to {MAX_BLEND_MB} MB</span>
          <input ref={fileRef} className="sr-only" type="file" accept=".blend" data-testid="upload-blend" disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
        </label>
        {'file' in source && (
          <p className="picked">
            <span className="num" data-testid="upload-file">{source.file.name}, {formatSize(source.file.size)}</span>
            <button type="button" className="raised" disabled={busy} onClick={() => setSource({ scene: DEMO_SCENES[0]!.scene_id })}>Remove</button>
          </p>
        )}
      </section>
      <hr className="groove" />
      <section data-testid="settings">
        <h2>Settings</h2>
        <dl className="kv num">
          <dt>Frames</dt><dd>1 – {DEFAULT_JOB_FRAMES}</dd>
          {scene && <><dt>Resolution</dt><dd>{scene.res.width} × {scene.res.height}</dd><dt>Samples</dt><dd>{scene.spp}</dd></>}
          <dt>Price per frame</dt><dd>{formatCkb(DEFAULT_PRICE_PER_FRAME)} CKB</dd>
          <dt>Maximum</dt><dd title={fee === null ? 'Without the Hub fee' : 'With the Hub fee'}>{formatCkb(est)} CKB</dd>
        </dl>
      </section>
      <hr className="groove" />
      <section className="studio-start">
        <button type="button" className="raised primary wide" data-testid="render-start" disabled={busy} onClick={() => void start()}>
          {busy ? ('file' in source ? 'Uploading…' : 'Starting…') : 'Render over Fiber'}
        </button>
        {low && <p className="err" data-testid="balance-note">Not enough in the channel for all frames</p>}
        {apiError && <p className="err" role="alert" data-testid="job-error">{apiError}</p>}
        <a className="button quiet" data-testid="watch-replay" href={replayHref()}>Watch a recording</a>
      </section>
    </>
  );
  return <Frame mode="new" left={left} center={<Block><p className="muted studio-hint" data-testid="studio-empty">Pick a scene and press Render over Fiber.</p></Block>} />;
}

/** Queue, session error, "job not found" and a recording without a file; frames are not drawn then (except the queue, which shows a header). */
function JobState({ state }: { state: 'queued' | 'error' | 'job' }) {
  const { view, error, jobNotFound, mode } = useJobSession();
  const line = error ? <p className="job-error" role="alert" data-testid="session-error">{error}</p> : null;
  if (state === 'queued') {
    return (
      <>
        {line}
        <Notice title="In the queue" testid="queue-info" actions={<a className="button raised" data-testid="watch-replay" href={replayHref()}>Watch a recording</a>}>
          {view.position != null && <>Position <span className="num">{view.position}</span>. </>}
          {view.eta_s != null && <>About <span className="num">{view.eta_s}</span> s to start.</>}
        </Notice>
      </>
    );
  }
  if (state === 'job') return line;
  if (!error) return null;
  return (
    <Notice
      title={jobNotFound ? 'Render not found' : mode === 'replay' ? 'This recording cannot be played' : 'This render cannot be opened'}
      actions={
        <>
          {jobNotFound && <a className="button raised primary" data-testid="job-reset" href="/studio">Start a new render</a>}
          <a className="button raised" href={mode === 'replay' ? '/studio' : '/renders'}>{mode === 'replay' ? 'Back to testnet' : 'All renders'}</a>
        </>
      }
    >
      <span role="alert" data-testid="session-error">{error}</span>
    </Notice>
  );
}

type Tab = 'inspector' | 'log' | 'workers';
const TABS: [Tab, string][] = [['inspector', 'Inspector'], ['log', 'Log'], ['workers', 'Workers']];

/** Right column: Inspector / Log / Workers; selecting a frame switches back to Inspector. */
function RightTabs() {
  const { selectedK } = useJobSession();
  const [tab, setTab] = useState<Tab>('inspector');
  useEffect(() => {
    if (selectedK !== null) setTab('inspector');
  }, [selectedK]);
  return (
    <>
      {/* soft segment: tabs are raised, the selected one is inset */}
      <div className="studio-tabs" role="group" aria-label="Details">
        {TABS.map(([id, label]) => (
          <button key={id} type="button" className={tab === id ? 'inset' : 'raised'} data-testid={`tab-${id}`} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
      {tab === 'inspector' && (selectedK !== null ? <Inspector /> : <p className="muted" data-testid="inspector-empty">Select a frame in the grid</p>)}
      {tab === 'log' && <PaymentLog />}
      {tab === 'workers' && <Workers />}
    </>
  );
}

function Open() {
  const { view, mode, jobId, error, jobNotFound, networkDown } = useJobSession();
  const state = pageState({ mode, status: view.status, error, jobNotFound, networkDown, jobId });
  const trips = view.breakers.filter((b) => b.loss > 0).length; // INVOICE_FAIL: loss 0, nothing was paid
  useEffect(() => { if (mode === 'live' && jobId && trips) setTrips(localStorage, jobId, trips); }, [mode, jobId, trips]);
  if (state === 'error' || state === 'offline') {
    return <Frame mode={mode} center={<Block><JobTitle />{state === 'offline' ? <StandOffline /> : <JobState state="error" />}</Block>} />;
  }
  return (
    <Frame
      mode={mode}
      left={<><JobTitle /><JobControls /></>}
      center={
        <>
          <CbBanner />
          {(state === 'queued' || error) && <Block><JobState state={state} /></Block>}
          {state === 'job' && (
            <>
              <Timeline />
              <JobOutput />
            </>
          )}
        </>
      }
      right={state === 'job' ? <RightTabs /> : undefined}
    />
  );
}

/** Studio: `/studio` (new render, no session), `/studio/:id` (Live) and `/recording` (recording). The session lives while the screen is open; another job or recording means a new session. */
export function Studio({ route, search }: { route: Route; search: string }) {
  if (route.name === 'studio') return <NewRender />;
  const p: SessionParams = route.name === 'job' ? { mode: 'live', jobId: route.id } : { mode: 'replay', run: route.name === 'replay' ? route.run : null, speed: parseSpeed(search) };
  const key = p.mode === 'live' ? `live:${p.jobId}` : `replay:${p.run ?? ''}:${p.speed}`;
  return (
    <JobSessionProvider key={key} {...p}>
      <Open />
    </JobSessionProvider>
  );
}
