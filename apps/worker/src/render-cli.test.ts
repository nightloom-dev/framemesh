import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodePng } from '@framemesh/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildBlenderArgs, renderFile } from './blender.ts';
import { FAILURES, MAX_REQUEST_BYTES, parseRequest } from './render-cli.ts';

const CLI = new URL('./render-cli.ts', import.meta.url).pathname;
const base = { scene: 'neon-fiber-crystal', k: 12, seed: 7, samples: 16, width: 8, height: 6, denoise: false };
const tileBorder = { min_x: 0.5, max_x: 0.75, min_y: 0.25, max_y: 0.5 };

describe('buildBlenderArgs: reference and tile cases', () => {
  const input = { scenePath: '/s/x.blend', outPrefix: '/o/f', k: 12, seed: 7, spp: 16, res: { width: 128, height: 72 } };
  const expr = (a: string[]): string => a[a.indexOf('--python-expr') + 1]!;
  const sameOrder = (a: string[]): void => {
    expect(a.slice(0, 3)).toEqual(['-b', '--disable-autoexec', '/s/x.blend']);
    expect(a.slice(-2)).toEqual(['-f', '+12']); // everything after -f is ignored by Blender
    for (const flag of ['--python-expr', '-t', '-o', '-F']) expect(a.indexOf(flag)).toBeLessThan(a.indexOf('-f'));
  };

  it('worker frame: no denoise, no border (the expression the worker always had)', () => {
    const a = buildBlenderArgs(input);
    sameOrder(a);
    expect(expr(a)).toContain('c.use_denoising=False;c.use_adaptive_sampling=False');
    expect(expr(a)).toContain('s.render.use_border=False');
    expect(expr(a)).not.toContain('border_min');
    expect(buildBlenderArgs({ ...input, denoise: false })).toEqual(a);
  });

  it('reference: OpenImageDenoise on, no border, every setting stated', () => {
    const a = buildBlenderArgs({ ...input, denoise: true });
    sameOrder(a);
    expect(expr(a)).toContain("c.use_denoising=True;c.denoiser='OPENIMAGEDENOISE'");
    for (const part of ['c.seed=7', 'c.samples=16', 's.render.resolution_x=128', 's.render.resolution_y=72', 's.render.use_border=False']) expect(expr(a)).toContain(part);
  });

  it('tile: border and crop to border before -f, denoise off', () => {
    const a = buildBlenderArgs({ ...input, res: { width: 384, height: 216 }, border: tileBorder });
    sameOrder(a);
    expect(expr(a)).toContain('s.render.use_border=True;s.render.use_crop_to_border=True;s.render.border_min_x=0.5;s.render.border_max_x=0.75;s.render.border_min_y=0.25;s.render.border_max_y=0.5');
    expect(expr(a)).toContain('c.use_denoising=False');
    expect(expr(a)).not.toContain('use_border=False');
  });

  it('accepts a tile at every edge of the frame (half-pixel shift) and the one-pixel bound itself', () => {
    const tb = (x: number, y: number, w: number, h: number) => ({ min_x: (x + 0.5) / w, max_x: (x + 64.5) / w, min_y: (h - y - 64 + 0.5) / h, max_y: (h - y + 0.5) / h });
    for (const [x, y] of [[0, 0], [320, 0], [0, 152], [320, 152]] as const) {
      expect(() => buildBlenderArgs({ ...input, res: { width: 384, height: 216 }, border: tb(x, y, 384, 216) })).not.toThrow();
    }
    expect(() => buildBlenderArgs({ ...input, border: { min_x: 0, max_x: 1 + 1 / 128, min_y: 0, max_y: 1 + 1 / 72 } })).not.toThrow();
  });

  it.each([
    { min_x: 0.5, max_x: 0.5, min_y: 0, max_y: 1 },
    { min_x: -0.1, max_x: 0.5, min_y: 0, max_y: 1 },
    { min_x: 0, max_x: Number.NaN, min_y: 0, max_y: 1 },
    { min_x: 0, max_x: 1, min_y: 0, max_y: 9 },
    { min_x: 0, max_x: 1 + 1 / 128 + 1e-9, min_y: 0, max_y: 1 }, // more than one pixel past the frame (width 128)
    { min_x: 0, max_x: 1, min_y: 0, max_y: 1 + 1 / 72 + 1e-9 },
    { min_x: 1, max_x: 1 + 0.5 / 128, min_y: 0, max_y: 1 }, // wholly beyond the right edge
    { min_x: 0, max_x: 1, min_y: 1, max_y: 1 + 0.5 / 72 }, // wholly beyond the top edge
    { min_x: 0, max_x: '1);import os' as unknown as number, min_y: 0, max_y: 1 },
  ])('refuses a bad border %j', (border) => {
    expect(() => buildBlenderArgs({ ...input, border })).toThrow('bad border');
  });
});

describe('parseRequest', () => {
  const ok = (o: unknown): unknown => parseRequest(JSON.stringify(o));
  it('accepts a reference, a tile and a frame request', () => {
    expect(ok(base)).toEqual(base);
    expect(ok({ ...base, border: tileBorder })).toEqual({ ...base, border: tileBorder });
    expect(ok({ ...base, scene: 'upload' })).toBeTruthy();
  });
  it.each([
    ['not JSON', 'nope'],
    ['an array', '[]'],
    ['null', 'null'],
    ['an unknown field', JSON.stringify({ ...base, extra: 1 })],
    ['a missing field', JSON.stringify({ ...base, denoise: undefined })],
    ['denoise as a string', JSON.stringify({ ...base, denoise: 'true' })],
    ['k negative', JSON.stringify({ ...base, k: -1 })],
    ['k fractional', JSON.stringify({ ...base, k: 1.5 })],
    ['seed above 2^31-1', JSON.stringify({ ...base, seed: 2 ** 31 })],
    ['samples zero', JSON.stringify({ ...base, samples: 0 })],
    ['too many pixels', JSON.stringify({ ...base, width: 5000, height: 5000 })],
    ['width as a string', JSON.stringify({ ...base, width: '8' })],
    ['border with a missing key', JSON.stringify({ ...base, border: { min_x: 0, max_x: 1, min_y: 0 } })],
    ['border with an extra key', JSON.stringify({ ...base, border: { ...tileBorder, z: 1 } })],
    ['border min above max', JSON.stringify({ ...base, border: { ...tileBorder, min_x: 0.9 } })],
    ['border as a number', JSON.stringify({ ...base, border: 1 })],
    ['input over the size cap (valid JSON, whitespace padding)', JSON.stringify(base) + ' '.repeat(MAX_REQUEST_BYTES)],
  ])('refuses %s', (_n, text) => {
    expect(() => parseRequest(text)).toThrow('bad request');
  });
  it.each(['../x', 'a/b', '/etc/passwd', '.hidden', 'a\\b', '', '..', 'a..b', 'x'.repeat(101), 5])('refuses the scene %j', (scene) => {
    expect(() => ok({ ...base, scene })).toThrow('bad scene');
  });
});

describe('fixed error texts', () => {
  it('are the documented table, as literals', () => {
    expect({ ...FAILURES }).toEqual({ 'bad request': 2, 'bad scene': 2, 'bad environment': 3, 'render failed': 4, 'render timed out': 5, interrupted: 6 });
    expect(MAX_REQUEST_BYTES).toBe(4096);
  });
});

// The entry as a real process, with a fake Blender (a shell script that behaves as its scene file says).
describe('entry process', () => {
  let root: string, scenes: string, tmp: string, pidFile: string, argsFile: string, fake: string;
  const children: number[] = [];
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const waitFor = async (cond: () => boolean, ms = 5000): Promise<void> => {
    for (const t0 = Date.now(); !cond() && Date.now() - t0 < ms; ) await new Promise((r) => setTimeout(r, 20));
  };
  const pids = (): number[] => (existsSync(pidFile) ? readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number) : []);

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'fm-cli-test-'));
    scenes = join(root, 'scenes');
    tmp = join(root, 'tmp');
    mkdirSync(scenes);
    mkdirSync(tmp);
    pidFile = join(root, 'pids');
    argsFile = join(root, 'args');
    const good = join(root, 'good.png');
    writeFileSync(good, await encodePng({ width: 8, height: 6, data: new Uint8ClampedArray(8 * 6 * 4).fill(200).map((v, i) => (i % 4 === 3 ? 255 : v)) }));
    fake = join(root, 'blender');
    writeFileSync(fake, `#!/bin/sh
echo $$ >> '${pidFile}'
printf '%s\\n' "$@" > '${argsFile}'
mode=$(cat "$3")
for a in "$@"; do [ "$prev" = "-o" ] && o="$a"; prev="$a"; done
f="$(echo "$o" | sed 's/####/0001/').png"
case "$mode" in
  ok) cp '${good}' "$f";;
  garbage) echo junk > "$f";;
  hang) sleep 60 & echo $! >> '${pidFile}'; wait;;
esac
exit 0
`);
    chmodSync(fake, 0o755);
  });
  afterEach(() => {
    for (const p of [...pids(), ...children]) if (alive(p)) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } }
    rmSync(root, { recursive: true, force: true });
  });

  const scene = (name: string, mode: string): void => writeFileSync(join(scenes, `${name}.blend`), mode);
  function start(input: string, env: Record<string, string> = {}) {
    const p = spawn(process.execPath, [CLI], {
      env: { PATH: '/usr/bin:/bin', TMPDIR: tmp, BLENDER_BIN: fake, SCENES_DIR: scenes, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    children.push(p.pid!);
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (c: Buffer) => out.push(c));
    p.stderr.on('data', (c: Buffer) => (err += c));
    const done = new Promise<{ code: number | null; stdout: Buffer; stderr: string }>((res) =>
      p.on('close', (code) => res({ code, stdout: Buffer.concat(out), stderr: err })));
    p.stdin.end(input);
    return { p, done };
  }
  const run = (name: string, body: unknown = { ...base, scene: name }, env?: Record<string, string>) => start(JSON.stringify(body), env).done;

  it('success: the PNG on stdout, exit 0, nothing on stderr, temporary directory gone', async () => {
    scene('s', 'ok');
    const r = await run('s');
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.subarray(1, 4).toString()).toBe('PNG');
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('a tile request is checked against the size of the border', async () => {
    scene('s', 'ok'); // the fake writes 8x6: 0.5 * 16 wide, 0.5 * 12 high
    const body = { ...base, scene: 's', width: 16, height: 12, border: { min_x: 0, max_x: 0.5, min_y: 0, max_y: 0.5 } };
    expect((await run('s', body)).code).toBe(0);
    expect((await run('s', { ...body, border: { ...body.border, max_x: 0.75 } })).stderr).toBe('render failed\n');
    // The fake writes 8x6: round(7.6) = 8 and round(8.4) = 8 pass, floor or ceil would not.
    expect((await run('s', { ...body, width: 19, height: 15, border: { min_x: 0, max_x: 0.4, min_y: 0, max_y: 0.4 } })).code).toBe(0);
    expect((await run('s', { ...body, width: 21, height: 15, border: { min_x: 0, max_x: 0.4, min_y: 0, max_y: 0.4 } })).code).toBe(0);
  });

  it('every field of the request reaches the Blender command line and expression', async () => {
    scene('s', 'ok');
    const sel = (a: string[]) => ({ expr: a[a.indexOf('--python-expr') + 1]!, f: a.slice(-2) });
    const args = () => readFileSync(argsFile, 'utf8').split('\n').filter(Boolean);
    await run('s', { scene: 's', k: 31, seed: 12345, samples: 77, width: 8, height: 6, denoise: true });
    let { expr, f } = sel(args());
    for (const p of ['c.seed=12345', 'c.samples=77', 's.render.resolution_x=8', 's.render.resolution_y=6', 'c.use_denoising=True', 's.render.use_border=False']) expect(expr).toContain(p);
    expect(f).toEqual(['-f', '+31']);
    expect(args()[2]).toBe(join(scenes, 's.blend'));
    await run('s', { scene: 's', k: 2, seed: 9, samples: 3, width: 16, height: 12, denoise: false, border: { min_x: 0.25, max_x: 0.75, min_y: 0.125, max_y: 0.625 } });
    ({ expr, f } = sel(args()));
    for (const p of ['c.seed=9', 'c.samples=3', 's.render.resolution_x=16', 's.render.resolution_y=12', 'c.use_denoising=False', 'use_border=True', 'use_crop_to_border=True', 'border_min_x=0.25', 'border_max_x=0.75', 'border_min_y=0.125', 'border_max_y=0.625']) expect(expr).toContain(p);
    expect(f).toEqual(['-f', '+2']);
  });

  it('SCENES_DIR and BLENDER_BIN must be absolute paths', async () => {
    scene('s', 'ok');
    for (const env of [{ SCENES_DIR: 'scenes' }, { BLENDER_BIN: 'blender' }] as Record<string, string>[]) {
      expect(await run('s', undefined, env)).toMatchObject({ code: 3, stderr: 'bad environment\n' });
    }
  });

  it('more than 4096 bytes on stdin are refused (valid JSON, whitespace padding)', async () => {
    scene('s', 'ok');
    const r = await start(JSON.stringify({ ...base, scene: 's' }) + ' '.repeat(MAX_REQUEST_BYTES)).done;
    expect([r.code, r.stderr, r.stdout.length]).toEqual([2, 'bad request\n', 0]);
    expect(pids()).toEqual([]);
  });

  it('exit code 0 without an output file is a failure', async () => {
    scene('s', 'nofile');
    const r = await run('s');
    expect([r.code, r.stderr, r.stdout.length]).toEqual([4, 'render failed\n', 0]);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('garbage output and a PNG of the wrong size are failures', async () => {
    scene('g', 'garbage');
    scene('s', 'ok');
    expect(await run('g')).toMatchObject({ code: 4, stderr: 'render failed\n' });
    expect(await run('s', { ...base, scene: 's', width: 9 })).toMatchObject({ code: 4, stderr: 'render failed\n' });
  });

  it('bad requests and scenes: fixed text, nothing on stdout, no echo of the input', async () => {
    scene('s', 'ok');
    writeFileSync(join(root, 'outside.blend'), 'ok');
    symlinkSync(join(root, 'outside.blend'), join(scenes, 'link.blend'));
    mkdirSync(join(scenes, 'dir.blend'));
    for (const [body, text] of [
      ['{"secret-field": 1}', 'bad request'],
      [JSON.stringify({ ...base, scene: '../outside' }), 'bad scene'],
      [JSON.stringify({ ...base, scene: 'missing' }), 'bad scene'],
      [JSON.stringify({ ...base, scene: 'link' }), 'bad scene'],
      [JSON.stringify({ ...base, scene: 'dir' }), 'bad scene'],
    ] as const) {
      const r = await start(body).done;
      expect([r.code, r.stderr, r.stdout.length]).toEqual([2, `${text}\n`, 0]);
    }
    expect(pids()).toEqual([]); // Blender never started
  }, 20_000); // several entry processes spawned one after another: more than the default 5 s on a busy machine

  it('a missing BLENDER_BIN or SCENES_DIR, or a bad time limit', async () => {
    scene('s', 'ok');
    for (const env of [{ BLENDER_BIN: join(root, 'nope') }, { SCENES_DIR: '' }, { RENDER_TIMEOUT_MS: '5' }, { RENDER_TIMEOUT_MS: 'abc' }] as Record<string, string>[]) {
      const r = await run('s', undefined, env);
      expect([r.code, r.stderr]).toEqual([3, 'bad environment\n']);
    }
  });

  it('the time limit kills the whole process group and cleans up', async () => {
    scene('h', 'hang');
    const r = await run('h', undefined, { RENDER_TIMEOUT_MS: '1000' });
    expect([r.code, r.stderr, r.stdout.length]).toEqual([5, 'render timed out\n', 0]);
    const p = pids();
    expect(p.length).toBe(2); // the shell and its sleep
    await waitFor(() => p.every((x) => !alive(x)));
    expect(p.map(alive)).toEqual([false, false]);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('%s to the entry kills Blender and removes the directory', async (sig) => {
    scene('h', 'hang');
    const { p, done } = start(JSON.stringify({ ...base, scene: 'h' }));
    await waitFor(() => pids().length === 2);
    expect(pids().length).toBe(2);
    p.kill(sig);
    const r = await done;
    expect([r.code, r.stderr, r.stdout.length]).toEqual([6, 'interrupted\n', 0]);
    const kids = pids();
    await waitFor(() => kids.every((x) => !alive(x)));
    expect(kids.map(alive)).toEqual([false, false]);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('a signal while the request is still unread stops the entry', async () => {
    scene('s', 'ok');
    // Readiness without touching production code: a preload reports on fd 3 once the entry has registered its SIGTERM handler
    // (before that, Node's default action would kill the process by the signal).
    const preload = "const on=process.on;process.on=function(e,...a){const r=on.call(this,e,...a);if(e==='SIGTERM')process.getBuiltinModule('node:fs').writeSync(3,'r');return r};";
    const p = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, CLI], { env: { PATH: '/usr/bin:/bin', TMPDIR: tmp, BLENDER_BIN: fake, SCENES_DIR: scenes }, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    children.push(p.pid!);
    let err = '';
    p.stderr.on('data', (c: Buffer) => (err += c));
    const closed = new Promise<number | null>((res) => p.on('close', res));
    const ready = new Promise<void>((res) => p.stdio[3]!.once('data', () => res()));
    p.stdin.write('{"scene"'); // never finished
    await ready;
    p.kill('SIGTERM');
    expect(await closed).toBe(6);
    expect(err).toBe('interrupted\n');
  });

  it('the Blender child gets only the allow-listed environment', async () => {
    scene('e', 'ok');
    const envFile = join(root, 'env');
    writeFileSync(fake, `#!/bin/sh\nenv > '${envFile}'\nexit 0\n`);
    await run('e', undefined, { WORKER_TOKEN: 'secret-1', COORDINATOR_URL: 'http://x' });
    const names = readFileSync(envFile, 'utf8').split('\n').filter(Boolean).map((l) => l.split('=')[0]!).filter((n) => n !== 'PWD' && n !== '_' && n !== 'SHLVL' && n !== 'OLDPWD');
    expect(names.sort()).toEqual(['HOME', 'LANG', 'PATH', 'TMPDIR']);
  });
});

describe('renderFile', () => {
  it('does not start Blender when the signal has already fired', async () => {
    let spawned = 0;
    const ac = new AbortController();
    ac.abort(new Error('interrupted'));
    const state = { exited: null, wasKilled: () => false };
    const spawnFn = (() => { spawned++; throw new Error('must not start'); }) as never;
    await expect(
      renderFile({ bin: '/x', timeoutMs: 1000, spawn: spawnFn }, { scenePath: '/s.blend', dir: '/tmp', k: 0, seed: 0, spp: 1, res: { width: 8, height: 6 } }, ac.signal, state),
    ).rejects.toThrow('interrupted');
    expect(spawned).toBe(0);
  });
});

describe('import', () => {
  it('starts nothing', async () => {
    const m = await import('./render-cli.ts');
    expect(typeof m.main).toBe('function');
  });
});
