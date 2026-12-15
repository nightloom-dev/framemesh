import { spawn as nodeSpawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { accessSync, constants, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DEMO_SCENES, JOB_ID_RE, MAX_BLEND_BYTES } from '@framemesh/protocol';
import { MAX_SEED, inRange, validRes } from './limits.ts';
import { stripPng } from './png.ts';
import type { Renderer, RenderRequest } from './renderer.ts';

/** SPEC 8.1: `-t 2`. */
const THREADS = 2;
/** SPEC 8.2: `timeout 60s`. */
const TIMEOUT_MS = 60_000;
/** SPEC 8.3: an uploaded .blend is at most 25 MB. */
export const MAX_SCENE_BYTES = MAX_BLEND_BYTES; // the coordinator serves the uploaded file unchanged: one limit
const MAX_SPP = 65536;

export interface BlenderArgsInput {
  scenePath: string;
  /** Output prefix without the frame number and extension, e.g. `<dir>/f`. */
  outPrefix: string;
  k: number;
  seed: number;
  spp: number;
  res: { width: number; height: number };
  /** OpenImageDenoise on (references only); default off, as for worker frames. */
  denoise?: boolean;
  /** Render only this rectangle and crop to it, fractions from the bottom-left corner (tiles only). */
  border?: RenderBorder;
}

/** Blender border as fractions of the frame; the half-pixel shift is already inside (scenes.md). */
export interface RenderBorder { min_x: number; max_x: number; min_y: number; max_y: number }

/** Checks the numbers that end up in the Python expression; they are never interpolated unchecked. */
function checkNumbers({ k, seed, spp, res }: Pick<BlenderArgsInput, 'k' | 'seed' | 'spp' | 'res'>): void {
  if (!inRange(k, 0, 1_000_000)) throw new Error('bad frame number');
  if (!inRange(seed, 0, MAX_SEED)) throw new Error('bad seed');
  if (!inRange(spp, 1, MAX_SPP)) throw new Error('bad sample count');
  if (!validRes(res)) throw new Error('bad resolution');
}

/**
 * Fractions go into the Python expression: finite numbers, per axis `0 <= min < 1` and `min < max <= 1 + 1/size`. A tile inside the
 * frame has `max = (edge + 0.5)/size` at most (half-pixel shift, `tileBorder`), i.e. at most half a pixel past 1;
 * one pixel is the bound.
 */
export function checkBorder(b: RenderBorder, res: { width: number; height: number }): void {
  const ok = (lo: unknown, hi: unknown, size: number) =>
    typeof lo === 'number' && typeof hi === 'number' && Number.isFinite(lo) && Number.isFinite(hi) && lo >= 0 && lo < 1 && lo < hi && hi <= 1 + 1 / size;
  if (typeof b !== 'object' || b === null || !ok(b.min_x, b.max_x, res.width) || !ok(b.min_y, b.max_y, res.height)) throw new Error('bad border');
}

/** The size of the PNG a border render gives: the fractions times the resolution (the half-pixel shift makes it exact). */
export function borderSize(b: RenderBorder, res: { width: number; height: number }): { width: number; height: number } {
  return { width: Math.round((b.max_x - b.min_x) * res.width), height: Math.round((b.max_y - b.min_y) * res.height) };
}

/** Python run inside Blender (see buildBlenderArgs): removes drivers of non-scene datablocks that read a scene property. */
export const SCENE_DRIVERS_PY = [
  'def X(o,t):',
  ' try:',
  '  r=o.path_resolve(t.data_path,False)',
  '  return isinstance(r.data.id_data,bpy.types.Scene) and r.path_from_id() not in ("frame_current","frame_float")',
  ' except Exception:',
  '  return False',
  'def Z(i):',
  ' d=getattr(i,"animation_data",None)',
  ' for f in list(d.drivers) if d else []:',
  '  for v in f.driver.variables:',
  '   for t in v.targets:',
  '    o=t.id if v.type=="SINGLE_PROP" else (bpy.context.view_layer if "LAYER" in t.context_property else s) if v.type=="CONTEXT_PROP" else None',
  '    if o is not None and X(o,t):',
  '     d.drivers.remove(f)',
  '     break',
  '   else:',
  '    continue',
  '   break',
  'for k in bpy.data.bl_rna.properties:',
  ' if k.type=="COLLECTION":',
  '  for q in getattr(bpy.data,k.identifier):',
  '   for i in (q,getattr(q,"node_tree",None)):',
  '    try:',
  '     Z(i)',
  '    except Exception:',
  '     pass',
].join('\n');

/** The Blender command line (SPEC 8.1). Settings go before `-f`: arguments apply in order. Pure; no shell. */
export function buildBlenderArgs(a: BlenderArgsInput): string[] {
  checkNumbers(a);
  if (a.border) checkBorder(a.border, a.res);
  const b = a.border;
  const expr = [
    'import bpy', 's=bpy.context.scene', 'c=s.cycles',
    // Scene animation would put the forced values back at render time (keyframes, NLA strips, drivers: simple-expression drivers run
    // even with --disable-autoexec). A deny-list of data paths cannot be complete (`view_layers[..].depsgraph.scene.render.x` and
    // `["cycles"]["seed"]` reach the same settings), so every F-curve of the scene goes, except colour management, and every driver
    // with no exception: a driver variable can read a setting that differs between the frame, the reference and the tile.
    // Actions: the scene's own, every NLA strip's (meta strips nest, hence W), all slots (layered actions: strips -> channelbags).
    "d=s.animation_data;p=lambda x:not x.data_path.startswith(('view_settings.','display_settings.'))",
    "[d.drivers.remove(x) for x in list(d.drivers)] if d else 0",
    // Drivers on every other datablock (worlds, materials, objects, shape keys, nested node trees...) go when a variable's path
    // leads to a property of a scene (SINGLE_PROP resolved from its ID; CONTEXT_PROP from the active scene or view layer), whatever
    // the text of the path says. Exempt: the scene's own frame_current / frame_float (equal in the frame, the reference and the
    // tile). A path that does not resolve is left alone: it is invalid in Blender too.
    `exec(${JSON.stringify(SCENE_DRIVERS_PY)})`,
    "W=lambda n:[n.action]+[a for u in n.strips for a in W(u)]",
    "A=([d.action]+[a for k in d.nla_tracks for u in k.strips for a in W(u)]) if d else []",
    "[[g.fcurves.remove(x) for x in list(g.fcurves) if p(x)] for a in A if a for l in a.layers for t in l.strips for g in t.channelbags]",
    "s.render.engine='CYCLES'", "c.device='CPU'",
    `c.seed=${a.seed}`, 'c.use_animated_seed=False',
    `c.samples=${a.spp}`, a.denoise ? "c.use_denoising=True;c.denoiser='OPENIMAGEDENOISE'" : 'c.use_denoising=False', 'c.use_adaptive_sampling=False',
    `s.render.resolution_x=${a.res.width}`, `s.render.resolution_y=${a.res.height}`, 's.render.resolution_percentage=100',
    b
      ? `s.render.use_border=True;s.render.use_crop_to_border=True;s.render.border_min_x=${b.min_x};s.render.border_max_x=${b.max_x};s.render.border_min_y=${b.min_y};s.render.border_max_y=${b.max_y}`
      : 's.render.use_border=False',
    's.render.use_file_extension=True',
    // Settings of an uploaded scene that make an honest frame differ from the reference (a stamp is burned into the pixels and
    // carries the render time; a time limit makes the sample count depend on machine speed; compositor nodes and the
    // sequencer work in pixels, so they differ at 128 px, full frame and tile). Guarded: not every build has every attribute.
    "f=lambda o,n,v:hasattr(o,n) and setattr(o,n,v)", "f(s.render,'use_stamp',False)", "f(c,'time_limit',0)",
    "f(s.render,'use_compositing',False)", "f(s.render,'use_sequencer',False)",
    "f(s.render,'use_freestyle',False)", "f(s.render,'use_multiview',False)", "f(c,'use_layer_samples','IGNORE')",
    // An honest frame is an opaque 8-bit RGB PNG whatever the uploaded scene says (film_transparent, RGBA, 16 bit, EXR):
    // the format goes first, because 8 bit is not valid for every format. Reference and tile take the same path.
    "i=s.render.image_settings;i.file_format='PNG';i.color_mode='RGB';i.color_depth='8'",
  ].join(';');
  return [
    '-b', '--disable-autoexec', a.scenePath,
    // A failing expression must fail the render, not render with half of the settings applied (the exit code stays 0 otherwise).
    '--python-exit-code', '1',
    '--python-expr', expr,
    '-t', String(THREADS),
    '-o', `${a.outPrefix}_####`, '-F', 'PNG',
    '-f', `+${a.k}`, // start-relative: the scene's start frame + k (contract)
  ];
}


export interface BlenderRendererOptions {
  /** Path to the Blender binary (BLENDER_BIN). */
  bin: string;
  /** Directory with the demo scenes `<scene_id>.blend` (SCENES_DIR). */
  scenesDir: string;
  /** HTTP base of the coordinator and the worker token, for `upload` scenes. */
  coordinatorUrl: string;
  token: string;
  /** Parent of the job directories, default `/tmp/job` (SPEC 8.2). */
  jobsRoot?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  spawn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
  /** Kills a whole process group; default `process.kill(-pid, 'SIGKILL')`. */
  killGroup?: (pid: number) => void;
}

/** Environment of the Blender child: an explicit allow-list; no token, no node URL, nothing inherited. */
export function childEnv(dir: string): Record<string, string> {
  return { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, LANG: 'C.UTF-8' };
}

/** Start check: BLENDER_BIN must be an executable file. Names the variable, never prints the path. */
export function assertBlender(bin: string): void {
  try {
    accessSync(bin, constants.X_OK);
  } catch {
    throw new Error('BLENDER_BIN is not an executable file');
  }
}

export interface RunOptions {
  bin: string;
  timeoutMs: number;
  spawn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
  /** Kills a whole process group; default `process.kill(-pid, 'SIGKILL')`. */
  killGroup?: (pid: number) => void;
}

/** What the caller needs to clean up after a run: set as soon as Blender is started. */
export interface RunState {
  exited: Promise<void> | null;
  wasKilled: () => boolean;
}

/** Runs Blender in its own process group. `exited` settles when the process is really gone. */
function run(o: RunOptions, args: string[], dir: string, signal: AbortSignal) {
  const doSpawn = o.spawn ?? nodeSpawn;
  const killGroup = o.killGroup ?? ((pid: number) => process.kill(-pid, 'SIGKILL'));
  const timeoutMs = o.timeoutMs;
  let killed = false;
  let child: ChildProcess;
  let settle!: () => void;
  const exited = new Promise<void>((r) => (settle = r));
  const done = new Promise<void>((resolve, reject) => {
    const stop = (why: Error): void => {
      if (killed) return;
      killed = true;
      try { if (child.pid) killGroup(child.pid); } catch { /* already gone */ }
      reject(why);
    };
    try {
      child = doSpawn(o.bin, args, { cwd: dir, env: childEnv(dir), detached: true, stdio: 'ignore' });
    } catch {
      settle();
      return reject(new Error('blender failed to start'));
    }
    const timer = setTimeout(() => stop(new Error(`render timed out after ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    const onAbort = (): void => stop(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    child.once('error', () => { clearTimeout(timer); settle(); stop(new Error('blender failed to start')); });
    child.once('close', (code, sig) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      settle();
      if (code === 0) resolve();
      else reject(new Error(sig ? `blender killed by ${sig}` : `blender exited with code ${code}`));
    });
  });
  return { done, exited, wasKilled: () => killed };
}

export interface RenderFileInput {
  scenePath: string;
  /** Existing empty directory; Blender writes `f_NNNN.png` here and runs with it as HOME and cwd. */
  dir: string;
  k: number;
  seed: number;
  spp: number;
  res: { width: number; height: number };
  denoise?: boolean;
  border?: RenderBorder;
}

/**
 * The render step shared by the worker and the single-render entry: one Blender run on a local scene file, then the
 * output must be exactly one PNG of the expected size. Success is decided by that file, not by the exit code (a Python
 * error in the expression leaves it 0). Returns the PNG without metadata. The caller owns `dir` and removes it after
 * `state.exited` settles.
 */
export async function renderFile(o: RunOptions, r: RenderFileInput, signal: AbortSignal, state: RunState): Promise<Uint8Array> {
  signal.throwIfAborted(); // a listener added to a signal that already fired would never run
  const proc = run(o, buildBlenderArgs({ ...r, outPrefix: join(r.dir, 'f') }), r.dir, signal);
  state.exited = proc.exited;
  state.wasKilled = proc.wasKilled;
  await proc.done;
  let raw: Buffer;
  try {
    const found = (await readdir(r.dir)).filter((f) => /^f_\d+\.png$/.test(f));
    if (found.length !== 1) throw new Error('unexpected output');
    raw = await readFile(join(r.dir, found[0]!));
  } catch {
    throw new Error('blender wrote no single output frame');
  }
  let png;
  try {
    png = stripPng(raw);
  } catch {
    throw new Error('output is not a valid PNG');
  }
  const want = r.border ? borderSize(r.border, r.res) : r.res;
  if (png.width !== want.width || png.height !== want.height) throw new Error('output PNG has the wrong size');
  return png.stripped;
}

export function createBlenderRenderer(o: BlenderRendererOptions): Renderer {
  const jobsRoot = o.jobsRoot ?? '/tmp/job';
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MS;
  const doFetch = o.fetch ?? fetch;
  const runOpts: RunOptions = { bin: o.bin, timeoutMs, spawn: o.spawn, killGroup: o.killGroup };
  const base = o.coordinatorUrl.replace(/\/+$/, '');

  async function fetchScene(job: string, dest: string, signal: AbortSignal): Promise<void> {
    const res = await doFetch(`${base}/api/jobs/${job}/scene`, {
      redirect: 'error',
      headers: { Authorization: `Bearer ${o.token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new Error(`scene download failed: HTTP ${res.status}`);
    }
    if (Number(res.headers.get('content-length') ?? 0) > MAX_SCENE_BYTES) {
      await res.body.cancel();
      throw new Error('scene is too large');
    }
    let seen = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        seen += chunk.length;
        cb(seen > MAX_SCENE_BYTES ? new Error('scene is too large') : null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as never), limit, createWriteStream(dest, { mode: 0o600 }), { signal });
  }

  /** The jobs root must be a real directory of this user (no symlink, no foreign owner); its mode is forced to 0700. */
  async function ensureRoot(): Promise<void> {
    await mkdir(jobsRoot, { recursive: true, mode: 0o700 });
    const st = await lstat(jobsRoot);
    if (!st.isDirectory() || st.uid !== process.getuid!()) throw new Error('bad jobs root');
    if ((st.mode & 0o777) !== 0o700) await chmod(jobsRoot, 0o700);
  }

  return {
    async render(req: RenderRequest, signal: AbortSignal): Promise<Uint8Array> {
      // Everything that reaches a path or the command line is checked first.
      if (typeof req.job_id !== 'string' || !JOB_ID_RE.test(req.job_id)) throw new Error('bad job id');
      const demo = DEMO_SCENES.find((s) => s.scene_id === req.scene);
      if (!demo && req.scene !== 'upload') throw new Error('unknown scene');
      checkNumbers({ k: req.k, seed: req.seed_k, spp: req.spp, res: req.res });
      signal.throwIfAborted();

      // The job directory name is random, so nothing under a predictable name is trusted; the root must be ours.
      let dir: string;
      try {
        await ensureRoot();
        dir = await mkdtemp(join(jobsRoot, `${req.job_id}-`));
      } catch {
        throw new Error('cannot create the job directory');
      }
      const state: RunState = { exited: null, wasKilled: () => false };
      try {
        let scenePath: string;
        if (demo) scenePath = join(o.scenesDir, `${demo.scene_id}.blend`);
        else {
          scenePath = join(dir, 'scene.blend');
          await fetchScene(req.job_id, scenePath, signal);
        }
        signal.throwIfAborted();
        return await renderFile(runOpts, { scenePath, dir, k: req.k, seed: req.seed_k, spp: req.spp, res: req.res }, signal, state);
      } finally {
        // After a kill the process may still be dying: remove the directory when it is gone, do not make the caller wait.
        const cleanup = (state.exited ?? Promise.resolve()).then(async () => {
          await rm(dir, { recursive: true, force: true });
        });
        if (state.wasKilled()) void cleanup.catch(() => {});
        else await cleanup;
      }
    },
  };
}
