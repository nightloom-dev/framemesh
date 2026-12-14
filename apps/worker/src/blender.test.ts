import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePng } from '@framemesh/protocol';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { buildBlenderArgs, childEnv, createBlenderRenderer, MAX_SCENE_BYTES } from './blender.ts';
import type { BlenderRendererOptions } from './blender.ts';
import type { RenderRequest } from './renderer.ts';

const req: RenderRequest = { job_id: 'job-1', k: 4, seed_k: 104, spp: 12, res: { width: 8, height: 6 }, scene: 'neon-fiber-crystal' };
const png = (w: number, h: number): Promise<Uint8Array> => encodePng({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(200).map((v, i) => (i % 4 === 3 ? 255 : v)) });
const ctl = () => new AbortController();

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'fm-worker-test-')); });
afterEach(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); });

type Fake = ChildProcess & EventEmitter;
/** A spawn whose child runs `act(args, child)`; the child has pid 4242. */
function fakeSpawn(act: (args: string[], child: Fake) => void) {
  const calls: { cmd: string; args: string[]; opts: Record<string, unknown>; child: Fake }[] = [];
  const spawn = ((cmd: string, args: string[], opts: Record<string, unknown>) => {
    const child = Object.assign(new EventEmitter(), { pid: 4242 }) as Fake;
    calls.push({ cmd, args, opts, child });
    act(args, child);
    return child;
  }) as unknown as BlenderRendererOptions['spawn'];
  return { spawn, calls };
}
const outFile = (args: string[], n = '0005'): string => args[args.indexOf('-o') + 1]!.replace('####', n) + '.png';
/** Job directories left under a root (flat, named <job_id>-<random>). */
const jobDirs = (r = root): string[] => readdirSync(r).filter((d) => d.startsWith('job-1-'));
const writeOut = (args: string[], bytes: Uint8Array): void => writeFileSync(outFile(args), bytes);
const exit0 = (child: Fake): void => queueMicrotask(() => child.emit('close', 0, null));

const opts = (extra: Partial<BlenderRendererOptions>): BlenderRendererOptions => ({
  bin: '/opt/blender/blender', scenesDir: '/scenes', coordinatorUrl: 'http://coord.test', token: 'tok-1', jobsRoot: root,
  // No test reaches the network: the fetch is always injected (a test that needs one passes its own).
  fetch: (async () => { throw new Error('network is not allowed in tests'); }) as unknown as typeof fetch,
  ...extra,
});

describe('buildBlenderArgs', () => {
  const a = buildBlenderArgs({ scenePath: '/s/x.blend', outPrefix: '/tmp/job/j/r/f', k: 4, seed: 104, spp: 12, res: { width: 384, height: 216 } });
  it('has every flag of SPEC 8.1, in the order Blender needs', () => {
    expect(a.slice(0, 3)).toEqual(['-b', '--disable-autoexec', '/s/x.blend']);
    expect(a.slice(a.indexOf('-t'), a.indexOf('-t') + 2)).toEqual(['-t', '2']);
    expect(a.slice(-2)).toEqual(['-f', '+4']); // start-relative: scene start frame + k
    expect(a[a.indexOf('-o') + 1]).toBe('/tmp/job/j/r/f_####');
    expect(a[a.indexOf('-F') + 1]).toBe('PNG');
    const at = (x: string): number => a.indexOf(x);
    for (const flag of ['--python-expr', '-t', '-o', '-F']) {
      expect(at(flag)).toBeGreaterThan(2);
      expect(at(flag)).toBeLessThan(at('-f'));
    }
  });
  it('the Python expression carries seed, samples, resolution, denoise and adaptive sampling off, CPU', () => {
    const expr = a[a.indexOf('--python-expr') + 1]!;
    for (const part of ['c.seed=104', 'c.samples=12', 'c.use_denoising=False', 'c.use_adaptive_sampling=False', "c.device='CPU'", 's.render.resolution_x=384', 's.render.resolution_y=216', 's.render.resolution_percentage=100', 's.render.use_file_extension=True']) {
      expect(expr).toContain(part);
    }
  });
  it('forces off the stamp, the Cycles time limit, the compositor and the sequencer, each guarded by hasattr', () => {
    const expr = a[a.indexOf('--python-expr') + 1]!;
    for (const part of ["f(s.render,'use_stamp',False)", "f(c,'time_limit',0)", "f(s.render,'use_compositing',False)", "f(s.render,'use_sequencer',False)", "f(s.render,'use_freestyle',False)", "f(s.render,'use_multiview',False)", "f(c,'use_layer_samples','IGNORE')", 'hasattr(o,n)']) {
      expect(expr).toContain(part);
    }
  });
  it('removes every scene driver and F-curve except colour management before it sets anything', () => {
    const expr = a[a.indexOf('--python-expr') + 1]!;
    for (const part of ['[d.drivers.remove(x) for x in list(d.drivers)] if d else 0', 'g.fcurves.remove(x)', 'd.nla_tracks', 'W(u)', 'channelbags', "not x.data_path.startswith(('view_settings.','display_settings.'))"]) expect(expr).toContain(part);
    expect(expr.indexOf('d.drivers.remove')).toBeLessThan(expr.indexOf('c.seed='));
  });
  it('removes drivers of every datablock whose variable path leads to a scene property, with the frame_current exemption', () => {
    const expr = a[a.indexOf('--python-expr') + 1]!;
    for (const part of ['path_resolve(t.data_path,False)', 'bpy.types.Scene', 'frame_current', 'frame_float', 'CONTEXT_PROP', 'SINGLE_PROP', 'bpy.context.view_layer', 'bpy.data.bl_rna.properties', 'node_tree', 'd.drivers.remove(f)', 'except Exception']) expect(expr).toContain(part);
    expect(expr.indexOf('bpy.types.Scene')).toBeLessThan(expr.indexOf('c.seed='));
  });
  it('makes a failing expression fail the render: --python-exit-code before --python-expr', () => {
    const i = a.indexOf('--python-exit-code');
    expect(a.slice(i, i + 2)).toEqual(['--python-exit-code', '1']);
    expect(i).toBeLessThan(a.indexOf('--python-expr'));
  });
  it('forces an opaque 8-bit RGB PNG, format first', () => {
    const expr = a[a.indexOf('--python-expr') + 1]!;
    const at = (x: string): number => expr.indexOf(x);
    for (const part of ["i.file_format='PNG'", "i.color_mode='RGB'", "i.color_depth='8'"]) expect(at(part)).toBeGreaterThan(-1);
    expect(at("i.file_format='PNG'")).toBeLessThan(at("i.color_mode='RGB'"));
    expect(at("i.color_mode='RGB'")).toBeLessThan(at("i.color_depth='8'"));
  });
  it.each([
    { seed: -1 }, { seed: 1.5 }, { seed: 2 ** 31 }, { seed: '1;import os' as unknown as number },
    { spp: 0 }, { k: -1 }, { k: 1.2 }, { res: { width: 0, height: 5 } }, { res: { width: 4000, height: 4000 } },
  ])('rejects bad numbers %j', (bad) => {
    expect(() => buildBlenderArgs({ scenePath: 's', outPrefix: 'o', k: 0, seed: 1, spp: 1, res: { width: 2, height: 2 }, ...bad })).toThrow();
  });
});

describe('renderer', () => {
  it('renders a demo scene: argument array, own process group, reduced environment, metadata stripped, directory removed', async () => {
    process.env.WORKER_TOKEN = 'test-token';
    const { spawn, calls } = fakeSpawn((args, child) => { void png(8, 6).then((b) => { writeOut(args, b); exit0(child); }); });
    const out = await createBlenderRenderer(opts({ spawn })).render(req, ctl().signal);
    delete process.env.WORKER_TOKEN;
    expect(out.length).toBeGreaterThan(8);
    const c = calls[0]!;
    expect(c.cmd).toBe('/opt/blender/blender');
    expect(c.args[2]).toBe('/scenes/neon-fiber-crystal.blend');
    expect(c.opts.detached).toBe(true);
    expect(String(c.opts.cwd).startsWith(join(root, 'job-1-'))).toBe(true);
    expect(Object.keys(c.opts.env as object).sort()).toEqual(Object.keys(childEnv('x')).sort());
    expect(JSON.stringify(c.opts.env)).not.toContain('test-token');
    expect(jobDirs()).toEqual([]);
  });

  it('writes only inside the job directory', async () => {
    const { spawn, calls } = fakeSpawn((args, child) => { void png(8, 6).then((b) => { writeOut(args, b); exit0(child); }); });
    await createBlenderRenderer(opts({ spawn })).render(req, ctl().signal);
    const o = calls[0]!.args[calls[0]!.args.indexOf('-o') + 1]!;
    expect(o.startsWith(join(root, 'job-1-'))).toBe(true);
    expect(o.includes('..')).toBe(false);
  });

  it.each([
    ['job id with a path', { job_id: '../etc' }, 'bad job id'],
    ['empty job id', { job_id: '' }, 'bad job id'],
    ['scene outside the list', { scene: '../../x' as never }, 'unknown scene'],
    ['bad seed', { seed_k: -5 }, 'bad seed'],
  ])('refuses %s before any path or process exists', async (_n, bad, msg) => {
    const { spawn, calls } = fakeSpawn(() => {});
    await expect(createBlenderRenderer(opts({ spawn })).render({ ...req, ...bad }, ctl().signal)).rejects.toThrow(msg);
    expect(calls).toHaveLength(0);
    expect(existsSync(join(root, 'etc'))).toBe(false);
  });

  it.each([
    ['non-zero exit', (_a: string[], c: Fake) => queueMicrotask(() => c.emit('close', 3, null)), /exited with code 3/],
    ['no output file', (_a: string[], c: Fake) => exit0(c), /no single output frame/],
    ['not a PNG', (a: string[], c: Fake) => { writeOut(a, new Uint8Array([1, 2, 3])); exit0(c); }, /not a valid PNG/],
  ])('rejects on %s with a short error without paths', async (_n, act, re) => {
    const { spawn } = fakeSpawn(act);
    const err = await createBlenderRenderer(opts({ spawn })).render(req, ctl().signal).catch((e: Error) => e);
    expect((err as Error).message).toMatch(re);
    expect((err as Error).message).not.toContain(root);
    expect(jobDirs()).toEqual([]);
  });

  it('rejects a PNG of the wrong size', async () => {
    const { spawn } = fakeSpawn((a, c) => { void png(9, 6).then((b) => { writeOut(a, b); exit0(c); }); });
    await expect(createBlenderRenderer(opts({ spawn })).render(req, ctl().signal)).rejects.toThrow(/wrong size/);
  });

  it('the timeout kills the process group and rejects', async () => {
    vi.useFakeTimers();
    const kills: number[] = [];
    const { spawn, calls } = fakeSpawn(() => {});
    const p = createBlenderRenderer(opts({ spawn, killGroup: (pid) => kills.push(pid) })).render(req, ctl().signal);
    const caught = p.catch((e: Error) => e);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(kills).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(kills).toEqual([4242]);
    expect(((await caught) as Error).message).toMatch(/timed out after 60 s/);
    calls[0]!.child.emit('close', null, 'SIGKILL');
    await vi.advanceTimersByTimeAsync(10);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 20));
    expect(jobDirs()).toEqual([]);
  });

  it('an abort kills the process at once and rejects without waiting for the exit', async () => {
    const kills: number[] = [];
    const { spawn } = fakeSpawn(() => {});
    const ac = ctl();
    const p = createBlenderRenderer(opts({ spawn, killGroup: (pid) => kills.push(pid) })).render(req, ac.signal);
    const caught = p.catch((e: Error) => e);
    await new Promise((r) => setTimeout(r, 20));
    ac.abort(new Error('cancelled'));
    expect(((await caught) as Error).message).toBe('cancelled');
    expect(kills).toEqual([4242]);
  });

  it('exactly one output file is required', async () => {
    const two = fakeSpawn((a, c) => { void png(8, 6).then((b) => { writeOut(a, b); writeFileSync(outFile(a, '0006'), b); exit0(c); }); });
    await expect(createBlenderRenderer(opts({ spawn: two.spawn })).render(req, ctl().signal)).rejects.toThrow(/no single output frame/);
  });

  it('a symlink planted at <jobsRoot>/<job_id> is not followed', async () => {
    const target = join(root, 'elsewhere');
    mkdirSync(target);
    symlinkSync(target, join(root, 'job-1'));
    const { spawn } = fakeSpawn((a, c) => { void png(8, 6).then((b) => { writeOut(a, b); exit0(c); }); });
    await createBlenderRenderer(opts({ spawn })).render(req, ctl().signal);
    expect(readdirSync(target)).toEqual([]);
  });

  it('a symlink as the jobs root is refused; a loose existing root is tightened to 0700', async () => {
    const real = join(root, 'real');
    mkdirSync(real);
    const link = join(root, 'link');
    symlinkSync(real, link);
    const { spawn, calls } = fakeSpawn(() => {});
    await expect(createBlenderRenderer(opts({ spawn, jobsRoot: link })).render(req, ctl().signal)).rejects.toThrow('cannot create the job directory');
    expect(calls).toHaveLength(0);
    expect(readdirSync(real)).toEqual([]);

    const loose = join(root, 'loose');
    mkdirSync(loose, { mode: 0o777 });
    chmodSync(loose, 0o777);
    const ok = fakeSpawn((a, c) => { void png(8, 6).then((b) => { writeOut(a, b); exit0(c); }); });
    await createBlenderRenderer(opts({ spawn: ok.spawn, jobsRoot: loose })).render(req, ctl().signal);
    expect(lstatSync(loose).mode & 0o777).toBe(0o700);
  });

  it('a jobs root that cannot be created gives a short error without the path', async () => {
    const file = join(root, 'plain-file');
    writeFileSync(file, 'x');
    const { spawn } = fakeSpawn(() => {});
    const err = (await createBlenderRenderer(opts({ spawn, jobsRoot: join(file, 'sub') })).render(req, ctl().signal).catch((e: Error) => e)) as Error;
    expect(err.message).toBe('cannot create the job directory');
    expect(err.message).not.toContain(root);
  });

  it('upload: a redirect from the scene endpoint is refused and its target is not touched', async () => {
    let hits = 0;
    const target = createServer((_q, r) => { hits++; r.end('x'); });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const tUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/x`;
    const server = createServer((_q, r) => { r.writeHead(302, { location: tUrl }).end(); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { spawn, calls } = fakeSpawn(() => {});
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await expect(createBlenderRenderer(opts({ spawn, fetch, coordinatorUrl: url })).render({ ...req, scene: 'upload' }, ctl().signal)).rejects.toThrow();
      expect(calls).toHaveLength(0);
      expect(hits).toBe(0);
    } finally {
      server.close();
      target.close();
    }
  });

  it('upload: fetches the scene with the bearer token into the job directory', async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: new Headers(init.headers).get('authorization') });
      return new Response(new Uint8Array([66, 76, 69, 78, 68, 69, 82]));
    }) as unknown as typeof fetch;
    let scene = '';
    const { spawn } = fakeSpawn((a, c) => {
      scene = a[2]!;
      expect(readFileSync(scene).length).toBe(7);
      void png(8, 6).then((b) => { writeOut(a, b); exit0(c); });
    });
    await createBlenderRenderer(opts({ spawn, fetch: fetchFn })).render({ ...req, scene: 'upload' }, ctl().signal);
    expect(seen).toEqual([{ url: 'http://coord.test/api/jobs/job-1/scene', auth: 'Bearer tok-1' }]);
    expect(scene.startsWith(join(root, 'job-1-'))).toBe(true);
    expect(jobDirs()).toEqual([]);
  });

  it('upload: HTTP error, declared size and streamed size over the limit are refused', async () => {
    const { spawn, calls } = fakeSpawn(() => {});
    const run = (res: Response) => createBlenderRenderer(opts({ spawn, fetch: (async () => res) as unknown as typeof fetch })).render({ ...req, scene: 'upload' }, ctl().signal);
    await expect(run(new Response('no', { status: 404 }))).rejects.toThrow(/HTTP 404/);
    await expect(run(new Response('x', { headers: { 'content-length': String(MAX_SCENE_BYTES + 1) } }))).rejects.toThrow(/too large/);
    const chunk = new Uint8Array(1024 * 1024);
    let n = 0;
    const body = new ReadableStream({ pull(c) { if (n++ < 26) c.enqueue(chunk); else c.close(); } });
    await expect(run(new Response(body))).rejects.toThrow(/too large/);
    expect(calls).toHaveLength(0);
    expect(jobDirs()).toEqual([]);
  });
});

describe('real process', () => {
  it('the group kill takes the grandchild too, and the directory goes away', async () => {
    const bin = join(root, 'fake-blender');
    // Outside `root`: afterEach removes root before onTestFinished runs, and the pids must survive until they are killed.
    const pidDir = mkdtempSync(join(tmpdir(), 'fm-worker-pids-'));
    const pidFile = join(pidDir, 'pids');
    writeFileSync(bin, `#!${process.execPath}
const { spawn } = require('node:child_process');
const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, process.pid + ' ' + gc.pid);
setInterval(() => {}, 1000);
`);
    chmodSync(bin, 0o755);
    mkdirSync(join(root, 'jobs'));
    const ac = ctl();
    let pids: number[] = [];
    const alive = (p: number): boolean => { try { process.kill(p, 0); return true; } catch { return false; } };
    const wait = async (cond: () => boolean): Promise<boolean> => {
      for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 50));
      return cond();
    };
    // Registered first: runs even when the test itself times out, so no fake blender or grandchild outlives it.
    onTestFinished(() => {
      ac.abort();
      if (existsSync(pidFile)) for (const x of readFileSync(pidFile, 'utf8').split(' ').map(Number)) { try { process.kill(x, 'SIGKILL'); } catch { /* gone */ } }
      rmSync(pidDir, { recursive: true, force: true });
    });
    const p = createBlenderRenderer(opts({ bin, jobsRoot: join(root, 'jobs'), timeoutMs: 1500 })).render(req, ac.signal).catch((e: Error) => e);
    try {
      expect(await wait(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').includes(' '))).toBe(true);
      pids = readFileSync(pidFile, 'utf8').split(' ').map(Number);
      expect(((await p) as Error).message).toMatch(/timed out/);
      expect(await wait(() => pids.every((x) => !alive(x)))).toBe(true);
      expect(await wait(() => readdirSync(join(root, 'jobs')).length === 0)).toBe(true);
    } finally {
      ac.abort();
      for (const x of pids) { try { process.kill(x, 'SIGKILL'); } catch { /* gone */ } }
    }
  }, 15_000);
});

describe('Dockerfile', () => {
  const d = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  it('pins Blender 4.5.17 and its sha256, and does not run as root', () => {
    expect(d).toContain('BLENDER_VERSION=4.5.17');
    expect(d).toContain('b7d09d1aa7c346fed1e56390e815dbf1589d47324734fbad9e2007fe75ca0b8d');
    expect(d).toMatch(/sha256sum -c/);
    expect(d).toMatch(/^USER worker$/m);
  });
  it('has an ignore file that keeps secrets and the task state out of the build context', () => {
    const ig = readFileSync(new URL('../Dockerfile.dockerignore', import.meta.url), 'utf8');
    expect(ig).toMatch(/^\*\*\/\.env$/m); // at any depth, not only in the root
    expect(ig).toMatch(/^\*\*\/\.env\.\*$/m);
    expect(ig).toMatch(/^!packages\/fnn\/src$/m);
    expect(ig).not.toMatch(/^!packages\/fnn$/m); // fixtures, scripts and tests of fnn stay out of the image context
    expect(ig).toMatch(/^\.longhaul$/m);
    expect(ig).toMatch(/^\.git$/m);
  });
});
