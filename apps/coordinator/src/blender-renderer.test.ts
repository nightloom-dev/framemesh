import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChildProcess } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodePng } from '@framemesh/protocol';
import { createReferences } from './refs.ts';
import { createBlenderRenderer } from './blender-renderer.ts';
import type { RenderRequest } from './refs.ts';

// The adapter against a fake entry (a small Node script written here): no Blender, no worker code.
let dir: string;
let entry: string;
let png: Uint8Array;
const events = () => (existsSync(join(dir, 'events')) ? readFileSync(join(dir, 'events'), 'utf8').trim().split('\n') : []);
const req = (scene: string, extra: Partial<RenderRequest> = {}): RenderRequest => ({ scene: scene as RenderRequest['scene'], k: 1, seed: 7, samples: 4, width: 8, height: 8, denoise: false, ...extra });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fm-adapter-'));
  png = await encodePng({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(200).map((v, i) => (i % 4 === 3 ? 255 : v)) });
  writeFileSync(join(dir, 'ok.png'), png);
  writeFileSync(join(dir, 'ref.png'), await encodePng({ width: 128, height: 72, data: Uint8ClampedArray.from({ length: 128 * 72 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 7919) % 251)) }));
  writeFileSync(join(dir, 'tile.png'), await encodePng({ width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4).fill(90).map((v, i) => (i % 4 === 3 ? 255 : v)) }));
  entry = join(dir, 'entry.ts');
  writeFileSync(
    entry,
    `import { readFileSync, appendFileSync } from 'node:fs';
const dir = ${JSON.stringify(dir)};
const log = (l) => appendFileSync(dir + '/events', l + '\\n');
const input = readFileSync(0, 'utf8');
const req = JSON.parse(input);
const ok = () => process.stdout.write(readFileSync(dir + '/ok.png'));
log('ready ' + req.scene);
log('start ' + req.scene + ' args=' + process.argv.length);
log('env ' + JSON.stringify(Object.keys(process.env).sort()));
log('environment ' + JSON.stringify(process.env));
log('input ' + input);
switch (req.scene) {
  case 'ok': ok(); break;
  case 'honest': process.stdout.write(readFileSync(dir + (req.border ? '/tile.png' : '/ref.png'))); break;
  case 'fail': process.stderr.write('render failed\\n'); process.exit(4);
  case 'garbage': process.stdout.write('not a png'); break;
  case 'big': process.on('SIGTERM', () => { log('term'); process.exit(6); }); setInterval(() => {}, 1000); log('ready'); process.stdout.write(Buffer.alloc(200000, 1)); break;
  case 'slow': setTimeout(() => { ok(); log('end slow'); }, 120); break;
  case 'hang': process.on('SIGTERM', () => { log('term'); setTimeout(() => process.exit(6), 80); }); setInterval(() => {}, 1000); break;
  case 'chatty': process.on('SIGTERM', () => process.stdout.write(Buffer.alloc(200000, 1), () => process.exit(6))); setInterval(() => {}, 1000); log('ready chatty'); break;
  case 'deaf': process.on('SIGTERM', () => log('term ignored')); setInterval(() => {}, 1000); break;
}
`,
  );
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const make = (o: Partial<Parameters<typeof createBlenderRenderer>[0]> = {}, logs: string[] = []) =>
  createBlenderRenderer({ entry, blenderBin: '/opt/blender/blender', scenesDir: '/scenes', limitMs: 5000, termWaitMs: 2000, log: (m) => logs.push(m), ...o });
const fresh = () => rmSync(join(dir, 'events'), { force: true });
/** one event-loop turn: the render has left the queue and started its child and timers (setImmediate is not faked) */
const started = () => new Promise<void>((r) => setImmediate(r));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('createBlenderRenderer', () => {
  it('refuses a missing entry and relative paths at creation', () => {
    expect(() => make({ entry: join(dir, 'nope.ts') })).toThrow(/entry does not exist/);
    expect(() => make({ entry: 'entry.ts' })).toThrow(/absolute/);
    expect(() => make({ scenesDir: 'scenes' })).toThrow(/absolute/);
  });

  it('returns the PNG; the request goes through stdin only and the child gets a small explicit environment', async () => {
    fresh();
    Reflect.set(process.env, 'WORKER_TOKEN_SECRET', 'must-not-leak'); // the coordinator's own environment holds a secret
    const logs: string[] = [];
    const border = { min_x: 0.1, max_x: 0.2, min_y: 0.3, max_y: 0.4 };
    const out = await make({ renderTimeoutMs: 20000, tmpDir: dir }, logs).render(req('ok', { border, width: 80, height: 80 }));
    // a 80x80 request with a border of 8x8 pixels: the fake's 8x8 PNG matches
    expect(out).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(out as Uint8Array).equals(Buffer.from(png))).toBe(true);
    const ev = events();
    expect(ev).toContain('start ok args=2'); // node + entry only: nothing on the command line
    const env = JSON.parse(ev.find((l) => l.startsWith('env '))!.slice(4)) as string[];
    expect(env.filter((n) => !n.startsWith('NODE_'))).toEqual(['BLENDER_BIN', 'PATH', 'RENDER_TIMEOUT_MS', 'SCENES_DIR', 'TMPDIR']);
    expect(JSON.parse(ev.find((l) => l.startsWith('input '))!.slice(6))).toEqual({ scene: 'ok', k: 1, seed: 7, samples: 4, width: 80, height: 80, denoise: false, border });
    expect(logs).toEqual([]);
    Reflect.deleteProperty(process.env, 'WORKER_TOKEN_SECRET');
  });

  it('the child gets exactly PATH=/usr/bin:/bin', async () => {
    fresh();
    await make().render(req('ok'));
    const env = JSON.parse(events().find((l) => l.startsWith('environment '))!.slice(12)) as Record<string, string>;
    expect(env.PATH).toBe('/usr/bin:/bin');
  });

  it('without limitMs the adapter stops the child at renderTimeoutMs + 5 s, not before (fake timers)', async () => {
    const kills = vi.spyOn(ChildProcess.prototype, 'kill');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = make({ renderTimeoutMs: 1000, limitMs: undefined }).render(req('hang')).catch((e: Error) => e);
    await started();
    vi.advanceTimersByTime(5999);
    expect(kills).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(kills.mock.calls).toEqual([['SIGTERM']]);
    expect(((await p) as Error).message).toBe('render timed out');
  });

  it('no timer is left once the child has ended: not the limit, not the SIGKILL timer (fake timers)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const logs: string[] = [];
    await make({}, logs).render(req('ok'));
    expect(vi.getTimerCount()).toBe(0);
    const p = make({ limitMs: 1000, termWaitMs: 2000 }, logs).render(req('hang')).catch((e: Error) => e);
    await started();
    vi.advanceTimersByTime(1000); // the limit: SIGTERM and the SIGKILL timer
    expect(vi.getTimerCount()).toBe(1);
    expect(((await p) as Error).message).toBe('render timed out'); // the child ended on SIGTERM
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(logs.join('\n')).not.toContain('SIGKILL');
  });

  it('output that arrives after the render was stopped changes nothing: one SIGTERM, the first reason stays', async () => {
    fresh();
    const kills = vi.spyOn(ChildProcess.prototype, 'kill');
    const ac = new AbortController();
    const p = make().render(req('chatty'), ac.signal).catch((e: Error) => e);
    await vi.waitFor(() => expect(events()).toContain('ready chatty'), { timeout: 10_000 });
    ac.abort(); // on SIGTERM the child writes far more than the size bound before it exits
    expect(((await p) as Error).message).toBe('render cancelled');
    expect(kills.mock.calls).toEqual([['SIGTERM']]);
  });

  it('a non-zero exit is a short fixed failure; the entry line goes to the log, not to the caller', async () => {
    const logs: string[] = [];
    const e = await make({}, logs).render(req('fail')).catch((x: Error) => x);
    expect((e as Error).message).toBe('render failed');
    expect(logs.join('\n')).toContain('code 4');
    expect(logs.join('\n')).toContain('render failed');
  });

  it('exit 0 with output that is not a PNG, or a PNG of another size, is a failure', async () => {
    await expect(make().render(req('garbage'))).rejects.toThrow('render output is not a valid PNG');
    await expect(make().render(req('ok', { width: 16, height: 16 }))).rejects.toThrow('wrong size');
    // the height alone differs
    await expect(make().render(req('ok', { height: 16 }))).rejects.toThrow('wrong size');
    await expect(make().render(req('ok', { width: 16 }))).rejects.toThrow('wrong size');
  });

  it('an answer beyond the size bound stops the child with SIGTERM and fails', async () => {
    fresh();
    await expect(make().render(req('big'))).rejects.toThrow('render output too large');
    expect(events()).toContain('term');
  });

  it('on its limit it sends SIGTERM and waits for the exit (no SIGKILL)', async () => {
    fresh();
    const logs: string[] = [];
    const t0 = Date.now();
    await expect(make({ limitMs: 2000 }, logs).render(req('hang'))).rejects.toThrow('render timed out');
    expect(events()).toContain('term');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(2070); // limit plus the entry's 80 ms of cleaning up
    expect(logs.join('\n')).not.toContain('SIGKILL');
  });

  it('SIGKILL is only the last resort after the further wait, and is logged', async () => {
    fresh();
    const logs: string[] = [];
    await expect(make({ limitMs: 2000, termWaitMs: 300 }, logs).render(req('deaf'))).rejects.toThrow('render timed out');
    expect(events()).toContain('term ignored');
    expect(logs.join('\n')).toContain('SIGKILL');
  });

  it('cancel sends SIGTERM and rejects after the exit; a request cancelled in the queue never starts', async () => {
    fresh();
    const r = make();
    const ac = new AbortController();
    const first = r.render(req('hang'), ac.signal).catch((e: Error) => e);
    const queued = new AbortController();
    const second = r.render(req('ok'), queued.signal).catch((e: Error) => e);
    queued.abort();
    await vi.waitFor(() => expect(events()).toContain('ready hang'), { timeout: 10_000 }); // the first child is up and waiting
    ac.abort();
    expect(((await first) as Error).message).toBe('render cancelled');
    expect(((await second) as Error).message).toBe('render cancelled');
    expect(events().filter((l) => l.startsWith('start '))).toEqual(['start hang args=2']);
    expect(events()).toContain('term');
  });

  it('never two children at once: the second starts after the first has ended', async () => {
    fresh();
    const r = make();
    const all = await Promise.all([r.render(req('slow')), r.render(req('ok')), r.render(req('slow'))]);
    expect(all).toHaveLength(3);
    const order = events().filter((l) => /^(start|end)/.test(l));
    expect(order).toEqual(['start slow args=2', 'end slow', 'start ok args=2', 'start slow args=2', 'end slow']);
  });

  it('more than maxQueued waiting renders: the next request fails at once with a fixed error', async () => {
    const r = make({ maxQueued: 2 });
    const running = r.render(req('slow')); // starts at once
    const q1 = r.render(req('ok'));
    const q2 = r.render(req('ok'));
    await expect(r.render(req('ok'))).rejects.toThrow('render queue full');
    expect(await Promise.all([running, q1, q2])).toHaveLength(3);
    expect(await r.render(req('ok'))).toBeInstanceOf(Uint8Array); // room again
  });

  it('a queued render whose signal is aborted leaves the queue at once and frees its place under the cap', async () => {
    fresh();
    const r = make({ maxQueued: 1 });
    const running = r.render(req('slow'));
    const ac = new AbortController();
    const queued = r.render(req('ok'), ac.signal).catch((e: Error) => e);
    await expect(r.render(req('ok'))).rejects.toThrow('render queue full');
    ac.abort();
    expect(((await queued) as Error).message).toBe('render cancelled'); // while the first is still running
    const again = r.render(req('ok')); // room again
    expect(await Promise.all([running, again])).toHaveLength(2);
    expect(events().filter((l) => l.startsWith('start '))).toEqual(['start slow args=2', 'start ok args=2']); // the aborted one never started
  });

  it('a queued render aborted settles while the running render is still running', async () => {
    fresh();
    const r = make();
    let runningDone = false;
    const running = r.render(req('slow')).then(() => (runningDone = true));
    const ac = new AbortController();
    const queued = r.render(req('ok'), ac.signal).catch((e: Error) => e);
    ac.abort();
    expect(((await queued) as Error).message).toBe('render cancelled');
    expect(runningDone).toBe(false); // it did not wait for its turn
    await running;
  });

  it('after an abort in the queue the next request still waits for the running render (never two children at once)', async () => {
    fresh();
    const r = make();
    const running = r.render(req('slow'));
    const ac = new AbortController();
    const aborted = r.render(req('slow'), ac.signal).catch((e: Error) => e);
    const next = r.render(req('ok'));
    ac.abort();
    await aborted;
    await Promise.all([running, next]);
    expect(events().filter((l) => /^(start|end)/.test(l))).toEqual(['start slow args=2', 'end slow', 'start ok args=2']);
  });

  it('create and cancel 100 jobs: their queued renders are gone and an honest job still prepares', async () => {
    fresh();
    const r = make({ maxQueued: 4 });
    const specs = new Map<string, { scene: 'neon-fiber-crystal'; spp: number; res: { width: number; height: number }; seed: number }>();
    const refs = createReferences({ renderer: r, jobs: (id) => specs.get(id) });
    const res = { width: 128, height: 72 };
    const quiet: Promise<unknown>[] = [];
    for (let i = 0; i < 100; i++) {
      specs.set(`c${i}`, { scene: 'slow' as 'neon-fiber-crystal', spp: 4, res, seed: 1 });
      quiet.push(refs.prepare(`c${i}`, 0)); // renders at once, the first one runs, the rest queue
      refs.abort(`c${i}`);
    }
    await Promise.all(quiet); // every aborted preparation returns quietly (no rejection)
    specs.set('honest', { scene: 'honest' as 'neon-fiber-crystal', spp: 4, res, seed: 1 });
    await refs.prepare('honest', 0);
    expect((await refs.get('honest', 0)).k).toBe(0);
    expect(events().filter((l) => l.startsWith('start slow')).length).toBeLessThanOrEqual(2);
  }, 20_000);

  it('an abort between the reference render and the tile render ends the preparation without a tile render', async () => {
    fresh();
    let renders = 0;
    const refs = createReferences({
      jobs: () => ({ scene: 'neon-fiber-crystal', spp: 4, res: { width: 128, height: 72 }, seed: 1 }),
      renderer: { render: async (rq) => (++renders, rq.border ? png : new Uint8Array(readFileSync(join(dir, 'ref.png')))) },
    });
    const p = refs.prepare('j', 0);
    refs.abort('j'); // the reference render is in flight
    await p;
    expect(renders).toBe(1);
    await expect(refs.get('j', 0)).rejects.toThrow();
    await refs.prepare('j', 0); // a later request for the ended job renders nothing
    expect(renders).toBe(1);
  });

  it('an abort that lands after the reference render finished and before the tile render starts: no tile render', async () => {
    fresh();
    let renders = 0;
    const refs: ReturnType<typeof createReferences> = createReferences({
      jobs: () => ({ scene: 'neon-fiber-crystal', spp: 4, res: { width: 128, height: 72 }, seed: 1 }),
      renderer: { render: async (rq) => (++renders, rq.border ? png : new Uint8Array(readFileSync(join(dir, 'ref.png')))) },
      // called after the reference was rendered and decoded, right before the tile render is requested
      randomInt: () => (refs.abort('j'), 0),
    });
    await refs.prepare('j', 0);
    expect(renders).toBe(1);
    await expect(refs.get('j', 0)).rejects.toThrow();
  });

  it('a failed render does not block the queue', async () => {
    const r = make();
    const a = r.render(req('fail')).catch(() => 'failed');
    expect(await r.render(req('ok'))).toBeInstanceOf(Uint8Array);
    expect(await a).toBe('failed');
  });
});
