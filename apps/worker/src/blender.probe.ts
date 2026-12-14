// Probe of the real Blender (task framemesh-f9q.8). Not a test and not part of `scripts/verify`: run by hand,
//   BLENDER_BIN=<blender 4.5.17> node apps/worker/src/blender.probe.ts [section numbers, e.g. 2 5]
// Prints one line per measurement; exits 1 when a yes/no check fails, 2 when BLENDER_BIN is missing.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEMO_SCENES, REF_SPP, REF_WIDTH, TILE_SIZE } from '@framemesh/protocol';
import { buildBlenderArgs, childEnv, createBlenderRenderer } from './blender.ts';
import { stripPng } from './png.ts';

const bin = process.env.BLENDER_BIN;
if (!bin) {
  console.error('BLENDER_BIN is not set');
  process.exit(2);
}
const scenesDir = new URL('../../../scenes', import.meta.url).pathname;
const only = new Set(process.argv.slice(2));
const want = (n: number): boolean => only.size === 0 || only.has(String(n));
const root = mkdtempSync(join(tmpdir(), 'fm-probe-'));
let failed = 0;
let seq = 0;

/** One result line: `ok` true/false is a yes/no check, null is a plain measurement. */
function report(id: string, what: string, ok: boolean | null, detail: string): void {
  if (ok === false) failed++;
  console.log(`${id.padEnd(5)} ${ok === null ? 'info' : ok ? 'PASS' : 'FAIL'}  ${what.padEnd(46)} ${detail}`);
}

interface Run { ms: number; status: number | null; out: string }
/** One Blender process, the way the renderer starts it (own cwd, allow-listed environment). */
function blender(args: string[], cwd: string): Run {
  const t0 = performance.now();
  const r = spawnSync(bin!, args, { cwd, env: childEnv(cwd), encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 26 });
  return { ms: performance.now() - t0, status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const must = (r: Run): Run => {
  if (r.status !== 0) throw new Error(`blender exited with ${r.status}\n${r.out.split('\n').slice(-8).join('\n')}`);
  return r;
};
const fresh = (name: string): string => {
  const d = join(root, `${name}-${seq++}`);
  mkdirSync(d);
  return d;
};
const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
const sec = (ms: number): string => (ms / 1000).toFixed(2);
const pngs = (d: string): string[] => readdirSync(d).filter((f) => f.endsWith('.png')).sort();
const exprOf = (args: string[]): number => args.indexOf('--python-expr') + 1;

const neon = DEMO_SCENES[0]!;
const neonPath = join(scenesDir, `${neon.scene_id}.blend`);
const SMALL_WIDTH = 128; // the small render of sections 1 to 4, not a reference render
const small = { k: 12, seed: 7, spp: 4, res: { width: SMALL_WIDTH, height: 72 } };

/** Renders with buildBlenderArgs as is; `tweak` may edit the argument list. Returns the raw file Blender wrote. */
function renderRaw(scenePath: string, o: Partial<typeof small> = {}, tweak?: (a: string[]) => string[]): { raw: Buffer; name: string; run: Run } {
  const dir = fresh('r');
  let args = buildBlenderArgs({ scenePath, outPrefix: join(dir, 'f'), ...small, ...o });
  if (tweak) args = tweak(args);
  const run = must(blender(args, dir));
  const f = pngs(dir);
  if (f.length !== 1) throw new Error(`expected one png, got ${f.join(',') || 'none'}`);
  return { raw: readFileSync(join(dir, f[0]!)), name: f[0]!, run };
}
const size = (png: Uint8Array): string => { const p = stripPng(png); return `${p.width}x${p.height}`; };

/** Chunk types of a PNG in file order, runs collapsed: `IHDR tEXt×4 IDAT IEND`. */
function chunkTypes(p: Uint8Array): string {
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const types: string[] = [];
  for (let pos = 8; pos + 12 <= p.length; pos += 12 + v.getUint32(pos)) types.push(Buffer.from(p.subarray(pos + 4, pos + 8)).toString('latin1'));
  return types.reduce<string[]>((acc, t) => {
    const m = /^(.*?)(?:×(\d+))?$/.exec(acc.at(-1) ?? '');
    if (m && m[1] === t) acc[acc.length - 1] = `${t}×${Number(m[2] ?? 1) + 1}`;
    else acc.push(t);
    return acc;
  }, []).join(' ');
}

function section1(): void {
  const a = renderRaw(neonPath);
  report('1.1', 'renderer command renders (exit 0, one png)', a.name === 'f_0013.png', `flags: ${buildBlenderArgs({ scenePath: 'S', outPrefix: 'O/f', ...small }).filter((_, i, all) => i !== exprOf(all)).join(' ')}`);
  const abs = renderRaw(neonPath, {}, (x) => x.map((v) => (v === '+12' ? '12' : v)));
  report('1.2', 'SPEC `-f <k>` (no plus) is another frame', abs.name === 'f_0012.png', `-f 12 -> ${abs.name}, -f +12 -> ${a.name}: plain number is the absolute frame, + is start-relative`);
  const late = renderRaw(neonPath, {}, (x) => {
    const e = x.indexOf('--python-expr');
    const f = x.indexOf('-f');
    return [...x.slice(0, e), ...x.slice(e + 2, f), ...x.slice(f, f + 2), ...x.slice(e, e + 2)]; // -t -o -F, then -f, then the expression
  });
  report('1.3', 'settings after `-f` are ignored (order matters)', size(late.raw) !== '128x72', `-f first -> ${size(late.raw)} (scene size), expression first -> ${size(a.raw)}`);
}

/** Section 2: scripts inside a .blend. */
function section2(): void {
  const dir = fresh('exec');
  const text = join(dir, 'marker-text');
  const drv = join(dir, 'marker-driver');
  const blend = join(dir, 'trap.blend');
  const build = join(dir, 'build.py');
  writeFileSync(build, [
    'import bpy',
    "s=bpy.context.scene;s.render.engine='CYCLES'",
    "d=bpy.data.objects['Cube'].driver_add('location',0).driver;d.type='SCRIPTED'",
    `d.expression='[__import__("builtins").open(${JSON.stringify(drv)},"w").write("x"),0][1]'`,
    "t=bpy.data.texts.new('boot.py')",
    `t.write('open(${JSON.stringify(text)},"w").write("x")\\n');t.use_module=True`,
    `bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blend)})`,
  ].join('\n'));
  must(blender(['-b', '--factory-startup', '--disable-autoexec', '--python', build], dir));
  const clear = (): void => { rmSync(text, { force: true }); rmSync(drv, { force: true }); };
  clear();
  const args = buildBlenderArgs({ scenePath: blend, outPrefix: join(dir, 'f'), k: 0, seed: 1, spp: 1, res: { width: 16, height: 16 } });
  must(blender(args, dir));
  const blocked = { text: !existsSync(text), driver: !existsSync(drv) };
  clear();
  must(blender(args.map((x) => (x === '--disable-autoexec' ? '--enable-autoexec' : x)), dir));
  const fired = { text: existsSync(text), driver: existsSync(drv) };
  for (const m of ['text', 'driver'] as const) {
    report(`2.${m === 'text' ? 1 : 2}`, `${m === 'text' ? 'text block (register on load)' : 'driver expression'}: blocked, control fires`, blocked[m] && fired[m],
      `marker with --disable-autoexec: ${blocked[m] ? 'NOT written' : 'WRITTEN'}; control --enable-autoexec: ${fired[m] ? 'written' : 'NOT written (the file cannot fire this mechanism)'}`);
  }
}

/** Section 3 and 4 share renders: seed, samples, size, metadata. */
async function section3and4(): Promise<void> {
  const renderer = createBlenderRenderer({ bin: bin!, scenesDir, coordinatorUrl: 'http://127.0.0.1:1', token: 'x', jobsRoot: join(root, 'jobs') });
  const sig = new AbortController().signal;
  const req = (o: { seed_k?: number; spp?: number; res?: { width: number; height: number } } = {}) =>
    ({ job_id: 'probe', k: 12, seed_k: 7, spp: 4, res: { width: SMALL_WIDTH, height: 72 }, scene: neon.scene_id, ...o });
  const a = await renderer.render(req(), sig);
  const a2 = await renderer.render(req(), sig);
  const b = await renderer.render(req({ seed_k: 8 }), sig);
  const c = await renderer.render(req({ spp: 8 }), sig);
  const wide = await renderer.render(req({ res: { width: 200, height: 50 } }), sig);
  const eq = (x: Uint8Array, y: Uint8Array): boolean => Buffer.compare(Buffer.from(x), Buffer.from(y)) === 0;
  const rawA = renderRaw(neonPath).raw;
  const rawA2 = renderRaw(neonPath).raw;
  if (want(3)) {
    report('3.1', 'output size equals the request', size(a) === '128x72' && size(wide) === '200x50', `128x72 -> ${size(a)}, 200x50 -> ${size(wide)}`);
    report('3.2', 'same seed twice: identical bytes', eq(a, a2), `renderer output equal: ${eq(a, a2)}; raw Blender files equal: ${Buffer.compare(rawA, rawA2) === 0}`);
    report('3.3', 'different seed: different bytes', !eq(a, b), `seed 7 vs 8 equal: ${eq(a, b)}`);
    report('3.4', 'more samples: different bytes', !eq(a, c), `4 vs 8 spp equal: ${eq(a, c)}`);
  }
  if (want(4)) {
    const rawTypes = chunkTypes(rawA);
    const outTypes = chunkTypes(a);
    const dropped = rawTypes.split(' ').map((t) => t.replace(/×\d+$/, '')).filter((t) => !['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND'].includes(t));
    report('4.1', 'Blender wrote (raw file)', null, rawTypes);
    report('4.2', 'renderer returns (after stripPng)', !/tEXt|zTXt|iTXt|tIME|eXIf/.test(outTypes), outTypes);
    report('4.3', 'metadata chunks Blender added', null, dropped.length ? dropped.join(' ') : 'none');
  }
}

function section5(): void {
  const cell = (label: string, args: (dir: string) => string[]): void => {
    const t = [0, 1, 2, 3].map(() => { const d = fresh('t'); return must(blender(args(d), d)).ms; });
    report('5', label, null, `cold ${sec(t[0]!)} s, warm median of 3 ${sec(median(t.slice(1)))} s (warm: ${t.slice(1).map(sec).join(' ')})`);
  };
  cell('trivial run, no scene', () => ['-b', '--disable-autoexec', '--python-expr', 'pass']);
  for (const s of DEMO_SCENES) {
    const scenePath = join(scenesDir, `${s.scene_id}.blend`);
    cell(`${s.scene_id}: scene load, no render`, () => ['-b', '--disable-autoexec', scenePath, '--python-expr', 'pass']);
    cell(`${s.scene_id}: full frame k=12 ${s.res.width}x${s.res.height} ${s.spp} spp`, (d) =>
      buildBlenderArgs({ scenePath, outPrefix: join(d, 'f'), k: 12, seed: 7, spp: s.spp, res: s.res }));
  }
}

// ---- section 6: one process vs many for the coordinator's two reference renders per frame ----
const SEED = 7;
const KS = [3, 9, 15, 21, 27, 33];
const TILE = { x: 160, y: 100, size: TILE_SIZE };
const REF_RES = { width: REF_WIDTH, height: 72 };

/** SPEC 5.2 / scenes.md recipe: +0.5 px shift, otherwise Blender's float32 truncation gives 64x65 or 64x63. */
function border(w: number, h: number): string {
  const { x, y, size: n } = TILE;
  return `s.render.use_border=True;s.render.use_crop_to_border=True;s.render.border_min_x=${(x + 0.5) / w};s.render.border_max_x=${(x + n + 0.5) / w};s.render.border_min_y=${(h - y - n + 0.5) / h};s.render.border_max_y=${(h - y + 0.5) / h}`;
}

/** Every setting of a render stated again each time, so nothing leaks from the previous render in the same process. */
function settings(res: { width: number; height: number }, spp: number, denoise: boolean, tile: boolean, w: number, h: number): string {
  return [
    `c.seed=${SEED}`, 'c.use_animated_seed=False', `c.samples=${spp}`, `c.use_denoising=${denoise ? 'True' : 'False'}`, 'c.use_adaptive_sampling=False',
    `s.render.resolution_x=${res.width}`, `s.render.resolution_y=${res.height}`, 's.render.resolution_percentage=100',
    tile ? border(w, h) : 's.render.use_border=False', 's.render.use_file_extension=True',
  ].join(';');
}
const HEAD = "import bpy;s=bpy.context.scene;c=s.cycles;s.render.engine='CYCLES';c.device='CPU';s.render.image_settings.file_format='PNG'";
/** Both renders of frame k as plain statements (no loop, so they fit in a --python-expr). */
function frameStatements(k: number, dir: string, w: number, h: number, spp: number): string {
  const one = (name: string, body: string): string => `${body};s.render.filepath=${JSON.stringify(join(dir, name))};bpy.ops.render.render(write_still=True)`;
  return [
    `s.frame_set(s.frame_start+${k})`,
    one(`ref_${k}`, settings(REF_RES, REF_SPP, true, false, w, h)),
    one(`tile_${k}`, settings({ width: w, height: h }, spp, false, true, w, h)),
  ].join(';');
}

function section6(): void {
  const s = neon;
  const scenePath = neonPath;
  const { width: w, height: h } = s.res;
  const dirA = fresh('a');
  const dirB = fresh('b');
  const dirC = fresh('c');
  const tA = { n: 0, ms: 0 };
  // (a) one process per render: the renderer's own command, expression edited for the reference (denoise) and the tile (border).
  for (const k of KS) {
    for (const kind of ['ref', 'tile'] as const) {
      const res = kind === 'ref' ? REF_RES : s.res;
      const args = buildBlenderArgs({ scenePath, outPrefix: join(dirA, `${kind}_${k}`), k, seed: SEED, spp: kind === 'ref' ? REF_SPP : s.spp, res });
      const i = exprOf(args);
      args[i] = kind === 'ref' ? args[i]!.replace('c.use_denoising=False', 'c.use_denoising=True') : args[i]!.replace('s.render.use_border=False', border(w, h));
      tA.ms += must(blender(args, dirA)).ms;
      tA.n++;
    }
  }
  // (b) one process per frame, both renders in one expression.
  let tB = 0;
  for (const k of KS) tB += must(blender(['-b', '--disable-autoexec', scenePath, '-t', '2', '--python-expr', `${HEAD};${frameStatements(k, dirB, w, h, s.spp)}`], dirB)).ms;
  // (c) one process for all frames, script read from a file the caller wrote.
  const script = join(dirC, 'frames.py');
  writeFileSync(script, `${HEAD}\n` + KS.map((k) => frameStatements(k, dirC, w, h, s.spp).replaceAll(';', '\n')).join('\n') + '\n');
  const tC = must(blender(['-b', '--disable-autoexec', scenePath, '-t', '2', '--python', script], dirC)).ms;

  const read = (d: string, name: string): Uint8Array => stripPng(readFileSync(join(d, name))).stripped;
  const same = (d: string): number => KS.flatMap((k) => [`ref_${k}`, `tile_${k}`]).filter((n) => {
    const base = pngs(dirA).find((f) => f.startsWith(`${n}_`))!;
    return Buffer.compare(Buffer.from(read(dirA, base)), Buffer.from(read(d, `${n}.png`))) === 0;
  }).length;
  const dims = new Set(KS.flatMap((k) => [`ref_${k}`, `tile_${k}`]).map((n) => size(read(dirC, `${n}.png`))));
  report('6.0', 'sizes of the 12 images from (c)', [...dims].sort().join(',') === '128x72,64x64', [...dims].join(', '));
  report('6.a', '(a) 12 processes (6 frames x 2 renders)', null, `${sec(tA.ms)} s total, ${sec(tA.ms / 12)} s per render`);
  report('6.b', '(b) 6 processes, 2 renders each', same(dirB) === 12, `${sec(tB)} s total, saves ${((1 - tB / tA.ms) * 100).toFixed(0)}%, bytes equal to (a): ${same(dirB)}/12`);
  report('6.c', '(c) 1 process, 12 renders from a script file', same(dirC) === 12, `${sec(tC)} s total, saves ${((1 - tC / tA.ms) * 100).toFixed(0)}%, bytes equal to (a): ${same(dirC)}/12`);

  // Trap: the border stays on. Reference render after a tile render, without stating use_border again.
  const dirT = fresh('leak');
  const leak = `${HEAD};${settings({ width: w, height: h }, 2, false, true, w, h)};s.render.filepath=${JSON.stringify(join(dirT, 'tile'))};bpy.ops.render.render(write_still=True);` +
    `s.render.resolution_x=128;s.render.resolution_y=72;s.render.filepath=${JSON.stringify(join(dirT, 'ref'))};bpy.ops.render.render(write_still=True)`;
  must(blender(['-b', '--disable-autoexec', scenePath, '-t', '2', '--python-expr', leak], dirT));
  report('6.t', 'trap: border left on, next 128x72 render', null, `comes out ${size(readFileSync(join(dirT, 'ref.png')))} instead of 128x72`);
}

try {
  if (want(1)) section1();
  if (want(2)) section2();
  if (want(3) || want(4)) await section3and4();
  if (want(5)) section5();
  if (want(6)) section6();
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
process.exit(failed ? 1 : 0);
