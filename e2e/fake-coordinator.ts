// Fake coordinator for Playwright: /api and /ws/jobs answer from the synthetic Replay recording
// (apps/web/public/replay/synthetic). The web live code is tested without a stand; scenarios against a real
// stand run with E2E_BASE_URL.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import type { Hex, JobEvent, JobInfo, ReplayManifest } from '@framemesh/protocol';

const REPLAY_DIR = join(import.meta.dirname, '../apps/web/public/replay');
/** Synthetic recording: deterministic source for the fake coordinator (12 frames, W2 foreign key on frame 5). */
export const RUN_DIR = join(REPLAY_DIR, 'synthetic');
export const HAS_RECORDING = existsSync(join(RUN_DIR, 'manifest.json'));
export const FAKE_JOB = 'job-fake-1';
/** The recording Replay plays by default (`default` in /replay/index.json): a real run from the stand. */
export const DEFAULT_RUN_DIR = existsSync(join(REPLAY_DIR, 'index.json'))
  ? join(REPLAY_DIR, (JSON.parse(readFileSync(join(REPLAY_DIR, 'index.json'), 'utf8')) as { default: string }).default)
  : RUN_DIR;

export function recording(dir = RUN_DIR): { manifest: ReplayManifest; events: JobEvent[] } {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as ReplayManifest;
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as JobEvent);
  return { manifest, events };
}

export interface FakeOptions {
  /** rewrites an event before it is sent to WS (AC-25) */
  mapEvent?: (e: JobEvent) => JobEvent;
  /** pause between events, ms */
  gapMs?: number;
}

export interface FakeCoordinator {
  manifest: ReplayManifest;
  /** events already sent to WS */
  sent: JobEvent[];
  /** refs requests: whether the frame was paid at request time */
  refsRequests: { payment_hash: string; paid: boolean }[];
}

export async function fakeCoordinator(page: Page, opts: FakeOptions = {}): Promise<FakeCoordinator> {
  const { manifest, events } = recording();
  const sent: JobEvent[] = [];
  const refsRequests: FakeCoordinator['refsRequests'] = [];
  const current = new Map<number, Hex>(); // k → payment_hash of the current attempt
  const paid = new Set<string>();
  const hashOf = (url: string) => new URL(url).searchParams.get('h') ?? '';

  await page.route('**/api/network', (r) => r.fulfill({ json: manifest.network }));
  await page.route('**/api/jobs', (r) =>
    r.request().method() === 'POST' ? r.fulfill({ json: { job_id: FAKE_JOB, status: 'running' } }) : r.fallback(),
  );
  // GET /api/jobs/:id: job size and price for the Studio session (JobInfo)
  await page.route(/\/api\/jobs\/[^/]+$/, (r) => {
    const info: JobInfo = { job_id: FAKE_JOB, scene: manifest.scene, status: 'running', frames: manifest.frames, price: manifest.price, verified: 0, verdicts: [] };
    return r.request().method() === 'GET' ? r.fulfill({ json: info }) : r.fallback();
  });
  await page.route(/\/api\/frames\/[^/]+\/\d+/, (r) => {
    const file = join(RUN_DIR, 'blobs', `${hashOf(r.request().url())}.bin`);
    return existsSync(file)
      ? r.fulfill({ contentType: 'application/octet-stream', body: readFileSync(file) })
      : r.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await page.route(/\/api\/jobs\/[^/]+\/refs\/\d+/, (r) => {
    const h = hashOf(r.request().url());
    refsRequests.push({ payment_hash: h, paid: paid.has(h) });
    const file = join(RUN_DIR, 'refs', `${h}.json`);
    return paid.has(h) && existsSync(file)
      ? r.fulfill({ contentType: 'application/json', body: readFileSync(file) })
      : r.fulfill({ status: 404, json: { error: 'not found' } });
  });
  await page.routeWebSocket(/\/ws\/jobs\//, (ws) => {
    let i = 0;
    const tick = () => {
      const e = events[i++];
      if (!e) return;
      if (e.type === 'frame_encrypted') current.set(e.k, e.payment_hash);
      if (e.type === 'frame_paid') paid.add(current.get(e.k) ?? '');
      const out = opts.mapEvent ? opts.mapEvent(e) : e;
      sent.push(out);
      ws.send(JSON.stringify(out));
      setTimeout(tick, opts.gapMs ?? 20);
    };
    tick();
  });
  return { manifest, sent, refsRequests };
}

/** Waits for the job to end (job_state done) and for every frame to be verified. */
export async function waitJobDone(page: Page, timeout = 90_000) {
  await expect(page.getByTestId('job-status')).toHaveText('complete', { timeout });
  const progress = page.getByTestId('job-progress');
  await expect(progress).toHaveAttribute('data-done', (await progress.getAttribute('data-total'))!, { timeout: 30_000 });
}
