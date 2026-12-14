import { isAbsolute, join } from 'node:path';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { assertBlender, checkBorder, renderFile } from './blender.ts';
import type { RenderBorder, RunState } from './blender.ts';
import { MAX_SEED, inRange, validRes } from './limits.ts';

// One render per process (ADR-0006): a JSON request on stdin, the PNG on stdout, one fixed line on stderr on failure.
// Importing this file starts nothing; `node render-cli.ts` does.

/** The only texts the entry ever writes to stderr, with the exit code of each. */
export const FAILURES = {
  'bad request': 2,
  'bad scene': 2,
  'bad environment': 3,
  'render failed': 4,
  'render timed out': 5,
  interrupted: 6,
} as const;
export type Failure = keyof typeof FAILURES;

class CliError extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure);
    this.failure = failure;
  }
}

/** A request is a few hundred bytes; anything larger is refused before parsing. */
export const MAX_REQUEST_BYTES = 4096;
/** Own time limit (SPEC 8.2: 60 s); `RENDER_TIMEOUT_MS` may change it within these bounds. */
export const DEFAULT_TIMEOUT_MS = 60_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 300_000;

/** Same fields as the coordinator's `RenderRequest` (apps/coordinator/src/refs.ts); apps may not import each other. */
export interface CliRequest {
  scene: string;
  k: number;
  seed: number;
  samples: number;
  width: number;
  height: number;
  denoise: boolean;
  border?: RenderBorder;
}

const FIELDS = new Set(['scene', 'k', 'seed', 'samples', 'width', 'height', 'denoise', 'border']);
const BORDER_FIELDS = ['min_x', 'max_x', 'min_y', 'max_y'];
const SCENE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/;

/** Validates the parsed request; every failure is the same fixed error. */
export function parseRequest(text: string): CliRequest {
  const bad = new CliError('bad request');
  if (Buffer.byteLength(text) > MAX_REQUEST_BYTES) throw bad;
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw bad;
  }
  if (typeof r !== 'object' || r === null || Array.isArray(r)) throw bad;
  if (Object.keys(r).some((f) => !FIELDS.has(f))) throw bad;
  const res = { width: r.width, height: r.height };
  if (typeof r.scene !== 'string' || !SCENE_NAME.test(r.scene) || r.scene.includes('..')) throw new CliError('bad scene');
  if (!inRange(r.k, 0, 1_000_000) || !inRange(r.seed, 0, MAX_SEED) || !inRange(r.samples, 1, 65536) || !validRes(res)) throw bad;
  if (typeof r.denoise !== 'boolean') throw bad;
  if (r.border !== undefined) {
    const b = r.border as Record<string, unknown>;
    if (typeof b !== 'object' || b === null || Object.keys(b).length !== 4 || BORDER_FIELDS.some((f) => !(f in b))) throw bad;
    try {
      checkBorder(b as unknown as RenderBorder, res as { width: number; height: number });
    } catch {
      throw bad;
    }
  }
  return r as unknown as CliRequest;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of process.stdin as AsyncIterable<Buffer>) {
    n += c.length;
    if (n > MAX_REQUEST_BYTES) throw new CliError('bad request');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** `<name>` or `<name>.blend` inside SCENES_DIR, a regular file (no symlink); the name has no separator by construction. */
async function sceneFile(dir: string, name: string): Promise<string> {
  const path = join(dir, name.endsWith('.blend') ? name : `${name}.blend`);
  try {
    if (!(await lstat(path)).isFile()) throw new Error();
  } catch {
    throw new CliError('bad scene');
  }
  return path;
}

function timeoutFromEnv(v: string | undefined): number {
  if (v === undefined || v === '') return DEFAULT_TIMEOUT_MS;
  const n = Number(v);
  if (!inRange(n, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)) throw new CliError('bad environment');
  return n;
}

async function render(signal: AbortSignal): Promise<Uint8Array> {
  const bin = process.env.BLENDER_BIN;
  const scenesDir = process.env.SCENES_DIR;
  if (!bin || !scenesDir || !isAbsolute(bin) || !isAbsolute(scenesDir)) throw new CliError('bad environment');
  try {
    assertBlender(bin);
  } catch {
    throw new CliError('bad environment');
  }
  const timeoutMs = timeoutFromEnv(process.env.RENDER_TIMEOUT_MS);
  const req = parseRequest(await readStdin());
  const scenePath = await sceneFile(scenesDir, req.scene);
  signal.throwIfAborted();
  let dir: string;
  try {
    dir = await mkdtemp(join(tmpdir(), 'fm-render-'));
  } catch {
    throw new CliError('render failed');
  }
  const state: RunState = { exited: null, wasKilled: () => false };
  try {
    return await renderFile(
      { bin, timeoutMs },
      { scenePath, dir, k: req.k, seed: req.seed, spp: req.samples, res: { width: req.width, height: req.height }, denoise: req.denoise, border: req.border },
      signal,
      state,
    );
  } finally {
    // After a kill the group may still be dying: the directory goes only when it is really gone.
    await (state.exited ?? Promise.resolve());
    await rm(dir, { recursive: true, force: true });
  }
}

/** Runs one render and exits the process. Nothing but the PNG goes to stdout. */
export async function main(): Promise<void> {
  const ac = new AbortController();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => {
    ac.abort(new Error('interrupted'));
    process.stdin.destroy(); // a signal while the request is still being read
  });
  let failure: Failure | null = null;
  let png: Uint8Array | null = null;
  try {
    png = await render(ac.signal);
  } catch (e) {
    failure =
      ac.signal.aborted ? 'interrupted'
      : e instanceof CliError ? e.failure
      : e instanceof Error && e.message.startsWith('render timed out') ? 'render timed out'
      : 'render failed';
  }
  if (png && !ac.signal.aborted) {
    process.stdout.write(png, () => process.exit(0));
    return;
  }
  const f = failure ?? 'interrupted';
  process.stderr.write(`${f}\n`, () => process.exit(FAILURES[f]));
}

if (import.meta.main) void main();
