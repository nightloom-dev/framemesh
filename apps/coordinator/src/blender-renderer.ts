import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { decodePng } from '@framemesh/protocol';
import type { RenderRequest, SceneRenderer } from './refs.ts';

/** The worker's own limit (RENDER_TIMEOUT_MS default, SPEC 8.2). */
export const ENTRY_TIMEOUT_MS = 60_000;
/** The adapter's limit sits this far above the entry's: the entry reports its own timeout first, this is the net under it. */
const LIMIT_MARGIN_MS = 5_000;
/** After SIGTERM the entry stops Blender and cleans up; SIGKILL leaves Blender running, so it is only the last resort. */
const TERM_WAIT_MS = 10_000;
/** The entry writes one short fixed line; more than this of stderr is dropped. */
const STDERR_KEEP = 200;

export interface BlenderRendererOptions {
  /** absolute path of the worker's render entry (`apps/worker/src/render-cli.ts`); checked to exist at creation */
  entry: string;
  blenderBin: string;
  scenesDir: string;
  /** the entry's own limit, passed to it as RENDER_TIMEOUT_MS; default 60000 */
  renderTimeoutMs?: number;
  /** the adapter's limit; default `renderTimeoutMs` + 5 s */
  limitMs?: number;
  /** how long to wait for the entry to exit after SIGTERM before SIGKILL; default 10 s */
  termWaitMs?: number;
  /** the entry's temporary directory parent; default the system's */
  tmpDir?: string;
  /** directory of an uploaded scene (`scene.blend`) by job id; scene 'upload' renders from there, undefined = no such file */
  uploadDir?: (job_id: string) => string | undefined;
  /** renders allowed to wait behind the running one; one more fails at once; default 32 */
  maxQueued?: number;
  /** node binary; default the running one */
  node?: string;
  log?: (msg: string) => void;
}

/** Largest PNG the entry can honestly answer with: raw 8-bit RGBA rows with filter bytes, plus a margin for headers and incompressible data. */
function maxPngBytes(w: number, h: number): number {
  const raw = h * (w * 4 + 1);
  return Math.ceil(raw * 1.01) + 1024;
}

/** Size of the image the request must produce (a tile is its border in pixels, as in docs/modules/worker-render-cli.md). */
function expectedSize(r: RenderRequest): { width: number; height: number } {
  const b = r.border;
  return b ? { width: Math.round((b.max_x - b.min_x) * r.width), height: Math.round((b.max_y - b.min_y) * r.height) } : { width: r.width, height: r.height };
}

/**
 * `SceneRenderer` over the worker's command-line entry (ADR-0006): one child process per render, the request as JSON on
 * stdin only, a PNG on stdout. One render at a time. `render` takes an optional AbortSignal (cancel).
 */
export function createBlenderRenderer(o: BlenderRendererOptions): SceneRenderer & { render(request: RenderRequest, signal?: AbortSignal): Promise<Uint8Array> } {
  type Render = (request: RenderRequest, signal?: AbortSignal) => Promise<Uint8Array>;
  for (const [name, p] of [['entry', o.entry], ['blenderBin', o.blenderBin], ['scenesDir', o.scenesDir]] as const) {
    if (!isAbsolute(p)) throw new Error(`renderer: ${name} must be an absolute path`);
  }
  let isFile = false;
  try {
    isFile = statSync(o.entry).isFile();
  } catch {
    // reported below
  }
  if (!isFile) throw new Error('renderer: the render entry does not exist');
  const timeout = o.renderTimeoutMs ?? ENTRY_TIMEOUT_MS;
  const limitMs = o.limitMs ?? timeout + LIMIT_MARGIN_MS;
  const termWaitMs = o.termWaitMs ?? TERM_WAIT_MS;
  const log = o.log ?? (() => {});
  const maxQueued = o.maxQueued ?? 32;
  // an explicit small environment: nothing of the coordinator's own (node RPC addresses, worker tokens) reaches the child
  const env = {
    PATH: '/usr/bin:/bin', // as the worker's own runner
    BLENDER_BIN: o.blenderBin,
    SCENES_DIR: o.scenesDir,
    RENDER_TIMEOUT_MS: String(timeout),
    TMPDIR: o.tmpDir ?? tmpdir(),
  };

  const run = (req: RenderRequest, signal?: AbortSignal) =>
    new Promise<Uint8Array>((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('render cancelled'));
      const want = expectedSize(req);
      const cap = maxPngBytes(want.width, want.height);
      // only these fields, only as JSON on stdin: nothing of the request reaches the command line
      let childEnv = env;
      let scene: string = req.scene;
      if (req.scene === 'upload') {
        // the entry reads `<SCENES_DIR>/scene.blend`: for an upload that directory is the job's own, and the entry still runs Blender with --disable-autoexec
        const dir = req.job_id === undefined ? undefined : o.uploadDir?.(req.job_id);
        if (!dir) return reject(new Error('render failed'));
        childEnv = { ...env, SCENES_DIR: dir };
        scene = 'scene';
      }
      const body = JSON.stringify({ scene, k: req.k, seed: req.seed, samples: req.samples, width: req.width, height: req.height, denoise: req.denoise, ...(req.border ? { border: req.border } : {}) });
      const child = spawn(o.node ?? process.execPath, [o.entry], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
      const out: Buffer[] = [];
      let size = 0;
      let err = '';
      let why: string | undefined;
      let killTimer: NodeJS.Timeout | undefined;
      const stop = (reason: string) => {
        if (why) return;
        why = reason;
        child.kill('SIGTERM');
        killTimer = setTimeout(() => {
          log('render entry did not exit after SIGTERM, sending SIGKILL (its Blender may be left running)');
          child.kill('SIGKILL');
        }, termWaitMs);
      };
      const limit = setTimeout(() => stop('render timed out'), limitMs);
      const onAbort = () => stop('render cancelled');
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdin.on('error', () => {}); // the entry may exit before reading everything
      child.stdin.end(body);
      child.stdout.on('data', (c: Buffer) => {
        size += c.length;
        if (size > cap) return stop('render output too large');
        if (!why) out.push(c);
      });
      child.stderr.on('data', (c: Buffer) => {
        if (err.length < STDERR_KEEP) err += c.toString('utf8', 0, STDERR_KEEP);
      });
      child.on('error', () => {
        why ??= 'render failed';
      });
      child.on('close', (code) => {
        clearTimeout(limit);
        clearTimeout(killTimer);
        signal?.removeEventListener('abort', onAbort);
        // the entry's own line is for the log only: never in the error, which travels on to the core's log and nothing else
        if (code !== 0 || why) log(`render entry ended with code ${code}${why ? ` (${why})` : ''}: ${err.split('\n')[0]!.replace(/[^\x20-\x7e]/g, '?')}`);
        if (why) return reject(new Error(why));
        if (code !== 0) return reject(new Error('render failed'));
        const png = new Uint8Array(Buffer.concat(out));
        // success is the picture, not the exit code: the entry exits 0 when its reader closes early
        decodePng(png).then(
          (img) => (img.width === want.width && img.height === want.height ? resolve(png) : reject(new Error('render output has the wrong size'))),
          () => reject(new Error('render output is not a valid PNG')),
        );
      });
    });

  // ponytail: one Blender at a time by a plain promise chain; a priority or fairness queue is not needed for 3 workers
  let tail: Promise<unknown> = Promise.resolve();
  let pending = 0; // the running render and the waiting ones
  return {
    render: ((req, signal) => {
      // ponytail: a plain cap; queued renders of ended jobs are not aborted (separate task)
      if (pending > maxQueued) return Promise.reject(new Error('render queue full'));
      if (signal?.aborted) return Promise.reject(new Error('render cancelled'));
      pending++;
      let started = false;
      let left = false; // out of the count, by finishing or by being aborted while queued
      const leave = () => {
        if (!left) pending--;
        left = true;
      };
      const mine = new Promise<Uint8Array>((resolve, reject) => {
        // aborted in the queue: gone at once, it does not wait for its turn and no longer counts toward the cap
        signal?.addEventListener('abort', () => !started && (leave(), reject(new Error('render cancelled'))), { once: true });
        tail.then(() => {
          if (left) return;
          started = true;
          return run(req, signal).then(resolve, reject);
        });
      });
      const p = mine;
      tail = tail.then(() => mine).then(leave, leave);
      return p;
    }) as Render,
  };
}
