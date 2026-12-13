import { spawn as nodeSpawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { accessSync, constants, createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DEMO_SCENES, MAX_FRAME_PIXELS } from '@framemesh/protocol';
import { stripPng } from './png.ts';
import type { Renderer, RenderRequest } from './renderer.ts';

const JOB_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** SPEC 8.1: `-t 2`. */
const THREADS = 2;
/** SPEC 8.2: `timeout 60s`. */
const TIMEOUT_MS = 60_000;
/** SPEC 8.3: an uploaded .blend is at most 25 MB. */
export const MAX_SCENE_BYTES = 25 * 1024 * 1024;
const MAX_SEED = 0x7fffffff; // Cycles seed is a signed 32-bit int
const MAX_SPP = 65536;

export interface BlenderArgsInput {
  scenePath: string;
  /** Output prefix without the frame number and extension, e.g. `<dir>/f`. */
  outPrefix: string;
  k: number;
  seed: number;
  spp: number;
  res: { width: number; height: number };
}

const isInt = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;

/** Checks the numbers that end up in the Python expression; they are never interpolated unchecked. */
function checkNumbers({ k, seed, spp, res }: Pick<BlenderArgsInput, 'k' | 'seed' | 'spp' | 'res'>): void {
  if (!isInt(k, 0, 1_000_000)) throw new Error('bad frame number');
  if (!isInt(seed, 0, MAX_SEED)) throw new Error('bad seed');
  if (!isInt(spp, 1, MAX_SPP)) throw new Error('bad sample count');
  if (!isInt(res.width, 1, MAX_FRAME_PIXELS) || !isInt(res.height, 1, MAX_FRAME_PIXELS) || res.width * res.height > MAX_FRAME_PIXELS) {
    throw new Error('bad resolution');
  }
}

/** The Blender command line (SPEC 8.1). Settings go before `-f`: arguments apply in order. Pure; no shell. */
export function buildBlenderArgs(a: BlenderArgsInput): string[] {
  checkNumbers(a);
  const expr = [
    'import bpy', 's=bpy.context.scene', 'c=s.cycles',
    "s.render.engine='CYCLES'", "c.device='CPU'",
    `c.seed=${a.seed}`, 'c.use_animated_seed=False',
    `c.samples=${a.spp}`, 'c.use_denoising=False', 'c.use_adaptive_sampling=False',
    `s.render.resolution_x=${a.res.width}`, `s.render.resolution_y=${a.res.height}`, 's.render.resolution_percentage=100',
    's.render.use_border=False', 's.render.use_file_extension=True',
  ].join(';');
  return [
    '-b', '--disable-autoexec', a.scenePath,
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

export function createBlenderRenderer(o: BlenderRendererOptions): Renderer {
  const jobsRoot = o.jobsRoot ?? '/tmp/job';
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MS;
  const doFetch = o.fetch ?? fetch;
  const doSpawn = o.spawn ?? nodeSpawn;
  const killGroup = o.killGroup ?? ((pid: number) => process.kill(-pid, 'SIGKILL'));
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

  /** Runs Blender in its own process group. `exited` settles when the process is really gone. */
  function run(args: string[], dir: string, signal: AbortSignal) {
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
      if (typeof req.job_id !== 'string' || !JOB_ID.test(req.job_id)) throw new Error('bad job id');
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
      let exited: Promise<void> | null = null;
      let wasKilled = (): boolean => false;
      try {
        let scenePath: string;
        if (demo) scenePath = join(o.scenesDir, `${demo.scene_id}.blend`);
        else {
          scenePath = join(dir, 'scene.blend');
          await fetchScene(req.job_id, scenePath, signal);
        }
        signal.throwIfAborted();
        const prefix = join(dir, 'f');
        const proc = run(
          buildBlenderArgs({ scenePath, outPrefix: prefix, k: req.k, seed: req.seed_k, spp: req.spp, res: req.res }),
          dir,
          signal,
        );
        exited = proc.exited;
        wasKilled = proc.wasKilled;
        await proc.done;
        let raw: Buffer;
        try {
          const found = (await readdir(dir)).filter((f) => /^f_\d+\.png$/.test(f));
          if (found.length !== 1) throw new Error('unexpected output');
          raw = await readFile(join(dir, found[0]!));
        } catch {
          throw new Error('blender wrote no single output frame');
        }
        let png;
        try {
          png = stripPng(raw);
        } catch {
          throw new Error('output is not a valid PNG');
        }
        if (png.width !== req.res.width || png.height !== req.res.height) throw new Error('output PNG has the wrong size');
        return png.stripped;
      } finally {
        // After a kill the process may still be dying: remove the directory when it is gone, do not make the caller wait.
        const cleanup = (exited ?? Promise.resolve()).then(async () => {
          await rm(dir, { recursive: true, force: true });
        });
        if (wasKilled()) void cleanup.catch(() => {});
        else await cleanup;
      }
    },
  };
}
