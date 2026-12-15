import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { RawData } from 'ws';
import { encodeAad, summarizeMetrics, toBase64 } from '@framemesh/protocol';
import { fixtures } from '@framemesh/protocol/fixtures';
import type { FrameMetrics, FrameRefs, Hex, JobEvent, ReplayManifest, Verdict, WorkerId } from '@framemesh/protocol';
import { createFrameBlobs } from './blobs.ts';
import type { Payments } from './core.ts';
import { createOutput } from './output.ts';
import { createReplayRecorder, QUIET_MS } from './replay.ts';
import type { ReplayFs } from './replay.ts';
import { createApiServer } from './server.ts';

const TOKEN = 'w1-token-aaaaaaaaaaaa';
const NODES = { w1: `0x02${'a1'.repeat(32)}`, w2: `0x02${'a2'.repeat(32)}`, w3: `0x02${'a3'.repeat(32)}` } as Record<WorkerId, Hex>;
const TOKENS = { w1: TOKEN, w2: 'w2-token-bbbbbbbbbbbb', w3: 'w3-token-cccccccccccc' };
const PREIMAGE = `0x${'22'.repeat(32)}` as Hex;
const NONCE = `0x${'33'.repeat(12)}` as Hex;
const refsOf = (k: number): FrameRefs => ({ k, x: 64, y: 8, ref_png: toBase64(new Uint8Array([1, 2, 3, k])), tile_png: toBase64(new Uint8Array([4, 5, 6, k])) });
/** signature + IEND: the smallest bytes output.ts keeps as a frame */
const MINI_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const SECRET_BLOB = (k: number) => new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x10 + k]);

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

async function boot(opts: { output?: boolean; replay?: boolean; fs?: ReplayFs; holdPay?: Promise<void>; graceMs?: number; closeMs?: number; verdicts?: Verdict[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'replay-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const logs: string[] = [];
  const payments: Payments = {
    async check(d) {
      return { ok: true, payment_hash: `0x${createHash('sha256').update(d.invoice).digest('hex')}` };
    },
    async pay() {
      await opts.holdPay;
      return { ok: true, preimage: PREIMAGE, fee: 5, payment_ms: 7 };
    },
    async verify() {
      return { verdict: opts.verdicts?.shift() ?? ('PASS' as Verdict), ssim: 1, tile_score: 1, laplace_ratio: 1, verify_ms: 3, ...(opts.output ? { png: MINI_PNG } : {}) };
    },
  };
  const network = fixtures.networkInfo;
  const recorder = createReplayRecorder({ dir, network, log: (m) => logs.push(m), fs: opts.fs, graceMs: opts.graceMs ?? 20, closeMs: opts.closeMs, clock: { now: () => 1_765_000_000_000 } });
  const output = opts.output ? createOutput({ job: (id) => api.coordinator.info(id) }) : undefined;
  const api = createApiServer({
    output,
    payments,
    references: { prepare: async () => {} },
    refs: { get: async (_j, k) => refsOf(k) },
    blobs: createFrameBlobs(),
    tokens: TOKENS,
    workerNodes: NODES,
    price: 100_000,
    maxFeeShannons: 6_000,
    replay: opts.replay === false ? undefined : recorder,
    log: (m) => logs.push(m),
  });
  cleanup.push(() => api.close());
  const { port } = await api.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const submit = async (frames: number) => {
    const r = await fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames }) });
    return ((await r.json()) as { job_id: string }).job_id;
  };
  /** a connected w1; `next` waits for its next assign */
  const connect = async (who: WorkerId = 'w1') => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/worker`);
    cleanup.push(() => ws.terminate());
    const inbox: Record<string, unknown>[] = [];
    let wake: (() => void) | undefined;
    ws.on('message', (d: RawData) => (inbox.push(JSON.parse(d.toString())), wake?.()));
    await new Promise((r) => ws.once('open', r));
    ws.send(JSON.stringify({ type: 'hello', worker: who, node_id: NODES[who], token: TOKENS[who] }));
    const assign = async () => {
      for (;;) {
        const i = inbox.findIndex((m) => m.type === 'assign');
        if (i >= 0) return inbox.splice(i, 1)[0]!;
        await new Promise<void>((r) => (wake = r));
      }
    };
    return { ws, assign };
  };
  const frame = async (w: Awaited<ReturnType<typeof connect>>, job: string, a: Record<string, unknown>, who: WorkerId = 'w1', ms: { render_ms: number; encrypt_ms: number } | object = {}) => {
    const k = a.k as number;
    await fetch(`${base}/api/frames/${job}/${k}`, { method: 'PUT', headers: { Authorization: `Bearer ${TOKENS[who]}` }, body: SECRET_BLOB(k) as BodyInit });
    w.ws.send(JSON.stringify({ type: 'frame_ready', job_id: job, k, nonce: NONCE, aad: encodeAad(job, k, NODES[who]), invoice: `inv-${job}-${k}-${Math.random()}`, ...ms }));
  };
  const hist = (job: string) => api.coordinator.history(job);
  const done = (job: string) => vi.waitFor(() => expect(hist(job).some((e) => e.type === 'job_state' && e.status !== 'running')).toBe(true));
  return { dir, base, logs, submit, connect, frame, hist, done, recorder, api };
}

const lines = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const allFiles = (root: string): string[] => readdirSync(root, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(join(root, e.name)) : [join(root, e.name)]));

describe('Replay recording of a job', () => {
  it('a done job: the record folder gets output.zip with the bytes the route serves; no ffmpeg, no output.mp4', async () => {
    const h = await boot({ output: true });
    const job = await h.submit(2);
    const w = await h.connect();
    for (let n = 0; n < 2; n++) await h.frame(w, job, await w.assign());
    await h.done(job);
    await vi.waitFor(() => expect(h.recorder.open).toBe(0));
    const served = Buffer.from(await (await fetch(`${h.base}/api/jobs/${job}/output.zip`)).arrayBuffer());
    expect(served.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))).toBe(true);
    expect(readFileSync(join(h.dir, job, 'output.zip')).equals(served)).toBe(true);
    expect(existsSync(join(h.dir, job, 'output.mp4'))).toBe(false);
  });

  it('metrics rows carry the worker timings of frame_ready; a worker that sends none gives 0', async () => {
    const h = await boot();
    const job = await h.submit(2);
    const w = await h.connect();
    await h.frame(w, job, await w.assign(), 'w1', { render_ms: 1234, encrypt_ms: 17 });
    await h.frame(w, job, await w.assign()); // an old worker: no fields
    await h.done(job);
    await vi.waitFor(() => expect(h.recorder.open).toBe(0)); // writes flushed
    const rows = lines(join(h.dir, job, 'metrics.jsonl')) as FrameMetrics[];
    const by = (k: number) => rows.find((r) => r.k === k)!;
    expect([by(0).render_ms, by(0).encrypt_ms]).toEqual([1234, 17]);
    expect([by(1).render_ms, by(1).encrypt_ms]).toEqual([0, 0]);
  });

  it('records manifest, events, metrics, blobs and refs in the contract layout, readable line by line', async () => {
    const h = await boot();
    const job = await h.submit(3);
    const w = await h.connect();
    for (let n = 0; n < 3; n++) {
      const a = await w.assign();
      await h.frame(w, job, a);
    }
    await h.done(job);
    await vi.waitFor(() => expect(h.recorder.open).toBe(0)); // state freed after the grace
    const run = join(h.dir, job);

    const manifest = JSON.parse(readFileSync(join(run, 'manifest.json'), 'utf8')) as ReplayManifest;
    expect(manifest).toEqual({ version: 1, run: job, job_id: job, scene: 'neon-fiber-crystal', frames: 3, price: 100_000, started_at: '2025-12-06T05:46:40.000Z', network: fixtures.networkInfo });
    expect(Object.keys(manifest).sort()).toEqual(Object.keys(fixtures.replayManifest).sort());

    // every event of the job, in the order emitted, in the contract shapes
    const events = lines(join(run, 'events.jsonl')) as JobEvent[];
    expect(events).toEqual(JSON.parse(JSON.stringify(h.hist(job))));
    expect(events.map((e) => e.type).at(-1)).toBe('job_done');
    for (const e of events) {
      const fx = fixtures.events[e.type] as Record<string, unknown>;
      for (const key of Object.keys(e)) expect(Object.keys(fx)).toContain(key);
    }

    // metrics: one row per verdict, accepted by summarizeMetrics
    const rows = lines(join(run, 'metrics.jsonl')) as FrameMetrics[];
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.k).sort()).toEqual([0, 1, 2]);
    expect(rows[0]).toEqual({ k: rows[0]!.k, worker: 'w1', render_ms: 0, encrypt_ms: 0, payment_ms: 7, verify_ms: 3, blob_bytes: 5, fee: 5, verdict: 'PASS' });
    expect(summarizeMetrics(rows)).toMatchObject({ frames: 3, passed: 3, success_rate: 1, fee_total: 15, blob_bytes_avg: 5, payment_ms: { p50: 7, p95: 7 } });

    // blob and refs of each paid attempt equal what the shell stored and serves
    const encrypted = events.filter((e) => e.type === 'frame_encrypted');
    expect(encrypted).toHaveLength(3);
    for (const e of encrypted) {
      expect(readFileSync(join(run, 'blobs', `${e.payment_hash}.bin`))).toEqual(Buffer.from(SECRET_BLOB(e.k)));
      const served = await (await fetch(`${h.base}/api/jobs/${job}/refs/${e.k}?h=${e.payment_hash}`)).text();
      expect(readFileSync(join(run, 'refs', `${e.payment_hash}.json`), 'utf8')).toBe(served);
    }
    expect(allFiles(run).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  it('writes no blob and no references before frame_paid, and a never-paid frame leaves none', async () => {
    let release!: () => void;
    const h = await boot({ holdPay: new Promise<void>((r) => (release = r)), graceMs: 1000 });
    const job = await h.submit(1);
    const w = await h.connect();
    await h.frame(w, job, await w.assign());
    await vi.waitFor(() => expect(h.hist(job).some((e) => e.type === 'frame_encrypted')).toBe(true));
    const run = join(h.dir, job);
    await vi.waitFor(() => expect((lines(join(run, 'events.jsonl')) as JobEvent[]).some((e) => e.type === 'frame_encrypted')).toBe(true));
    // encrypted and announced, payment in flight: nothing secret on disk, not even the byte pattern of the blob
    expect(readdirSync(join(run, 'blobs'))).toEqual([]);
    expect(readdirSync(join(run, 'refs'))).toEqual([]);
    for (const f of allFiles(run)) expect(readFileSync(f).includes(Buffer.from(SECRET_BLOB(0)))).toBe(false);
    expect(existsSync(join(run, 'metrics.jsonl'))).toBe(false);

    // cancelled while unpaid: consistent directory, still no blob or refs (the payment never completes)
    expect((await fetch(`${h.base}/api/jobs/${job}/cancel`, { method: 'POST' })).status).toBe(200);
    await vi.waitFor(() => expect(lines(join(run, 'events.jsonl')).map((e) => e.type)).toEqual(['job_state', 'frame_assigned', 'frame_encrypted', 'job_state']));
    expect(readdirSync(join(run, 'blobs'))).toEqual([]);
    expect(readdirSync(join(run, 'refs'))).toEqual([]);

    // the payment that was in flight finishes after the cancel: only now frame_paid, the blob and the references appear
    release();
    await vi.waitFor(() => expect(readdirSync(join(run, 'refs')).length).toBe(1));
    expect(readdirSync(join(run, 'blobs')).length).toBe(1);
    expect(lines(join(run, 'events.jsonl')).map((e) => e.type)).toContain('frame_paid');
  });

  it('a failed job (every worker fails its frame) leaves a consistent directory and frees its state', async () => {
    const h = await boot({ verdicts: ['SSIM_FAIL', 'SSIM_FAIL', 'SSIM_FAIL'] });
    const job = await h.submit(1);
    const ws = { w1: await h.connect('w1'), w2: await h.connect('w2'), w3: await h.connect('w3') };
    // each worker answers the one frame it is given; a FAIL bans it and the frame goes to the next
    for (const who of ['w1', 'w2', 'w3'] as const) void ws[who].assign().then((a) => h.frame(ws[who], job, a, who));
    await h.done(job);
    await vi.waitFor(() => expect(h.recorder.open).toBe(0));
    const run = join(h.dir, job);
    const events = lines(join(run, 'events.jsonl')) as JobEvent[];
    expect(events).toEqual(JSON.parse(JSON.stringify(h.hist(job))));
    expect(events.at(-1)).toMatchObject({ type: 'job_state', status: 'failed' });
    expect(JSON.parse(readFileSync(join(run, 'manifest.json'), 'utf8')).job_id).toBe(job);
    const rows = lines(join(run, 'metrics.jsonl')) as FrameMetrics[];
    expect(rows.map((r) => r.verdict)).toEqual(['SSIM_FAIL', 'SSIM_FAIL', 'SSIM_FAIL']);
    expect(summarizeMetrics(rows).passed).toBe(0);
    // the three paid attempts are all on disk
    expect(readdirSync(join(run, 'blobs'))).toHaveLength(3);
    expect(readdirSync(join(run, 'refs'))).toHaveLength(3);
  });

  it('a re-issued frame: blob and refs of every paid attempt are on disk', async () => {
    const h = await boot({ verdicts: ['SSIM_FAIL'] });
    const job = await h.submit(1);
    const w1 = await h.connect('w1');
    const w2 = await h.connect('w2');
    const first = await Promise.race([w1.assign().then((a) => ['w1', a] as const), w2.assign().then((a) => ['w2', a] as const)]);
    await h.frame(first[0] === 'w1' ? w1 : w2, job, first[1], first[0]);
    const other = first[0] === 'w1' ? 'w2' : 'w1';
    const second = await (other === 'w1' ? w1 : w2).assign();
    await h.frame(other === 'w1' ? w1 : w2, job, second, other);
    await h.done(job);
    await h.recorder.close(); // drains the queues: events, blobs and refs are on disk
    const run = join(h.dir, job);
    const hashes = (lines(join(run, 'events.jsonl')) as JobEvent[]).flatMap((e) => (e.type === 'frame_encrypted' ? [e.payment_hash] : []));
    expect(new Set(hashes).size).toBe(2);
    expect(readdirSync(join(run, 'refs')).length).toBe(2);
    expect(readdirSync(join(run, 'blobs')).sort()).toEqual(hashes.map((x) => `${x}.bin`).sort());
    expect(readdirSync(join(run, 'refs')).sort()).toEqual(hashes.map((x) => `${x}.json`).sort());
    expect((lines(join(run, 'metrics.jsonl')) as FrameMetrics[]).map((r) => r.verdict)).toEqual(['SSIM_FAIL', 'PASS']);
  });

  it('a re-issued frame: the second worker sends no timings and its row has 0, not the first worker\'s numbers', async () => {
    const h = await boot({ verdicts: ['SSIM_FAIL'] });
    const job = await h.submit(1);
    const w1 = await h.connect('w1');
    const w2 = await h.connect('w2');
    const first = await Promise.race([w1.assign().then((a) => ['w1', a] as const), w2.assign().then((a) => ['w2', a] as const)]);
    await h.frame(first[0] === 'w1' ? w1 : w2, job, first[1], first[0], { render_ms: 999, encrypt_ms: 9 });
    const other = first[0] === 'w1' ? 'w2' : 'w1';
    const second = await (other === 'w1' ? w1 : w2).assign();
    await h.frame(other === 'w1' ? w1 : w2, job, second, other);
    await h.done(job);
    await vi.waitFor(() => expect(h.recorder.open).toBe(0));
    const rows = lines(join(h.dir, job, 'metrics.jsonl')) as FrameMetrics[];
    expect(rows.map((r) => [r.verdict, r.render_ms, r.encrypt_ms])).toEqual([['SSIM_FAIL', 999, 9], ['PASS', 0, 0]]);
  });

  it('a recording failure is logged once and never fails or delays the job', async () => {
    const calls = { n: 0 };
    const failing: ReplayFs = {
      mkdir: async () => {},
      truncate: async () => {},
      write: async () => {},
      rename: async () => {},
      append: async () => {
        calls.n++;
        throw Object.assign(new Error('no space left on /secret/path'), { code: 'ENOSPC' });
      },
    };
    const h = await boot({ fs: failing });
    const job = await h.submit(2);
    const w = await h.connect();
    for (let n = 0; n < 2; n++) await h.frame(w, job, await w.assign());
    await h.done(job);
    expect(h.hist(job).at(-1)).toMatchObject({ type: 'job_done' });
    await vi.waitFor(() => expect(h.recorder.open).toBe(0));
    expect(calls.n).toBe(1); // after the first failure the job's recording stops
    expect(h.logs.filter((l) => l.includes('replay recording'))).toEqual([`replay recording of job ${job} stopped: ENOSPC; marked damaged.json`]);
  });

  it('the server hook hands balances events to the recorder', async () => {
    const h = await boot();
    const job = await h.submit(1);
    h.api.coordinator.publish(job, { type: 'balances', artist: 1, hub: 2, workers: { w1: 3, w2: 4, w3: 5 } });
    await vi.waitFor(() => expect((lines(join(h.dir, job, 'events.jsonl')) as JobEvent[]).some((e) => e.type === 'balances')).toBe(true));
  });

  it('with recording off nothing is written', async () => {
    const h = await boot({ replay: false });
    const job = await h.submit(1);
    const w = await h.connect();
    await h.frame(w, job, await w.assign());
    await h.done(job);
    expect(readdirSync(h.dir)).toEqual([]);
  });
});

describe('recorder paths', () => {
  const make = () => {
    const ops: string[] = [];
    const fs: ReplayFs = { mkdir: async (p) => void ops.push(`mkdir ${p}`), truncate: async () => {}, append: async (p) => void ops.push(`append ${p}`), write: async (p) => void ops.push(`write ${p}`), rename: async (_f, t) => void ops.push(`rename ${t}`) };
    return { ops, rec: createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs }) };
  };
  it('refuses a job id that is not a path component and a payment hash that is not 0x + 64 lowercase hex', async () => {
    const { ops, rec } = make();
    for (const bad of ['../x', 'a/b', '', 'a'.repeat(65), 'a b', '..']) rec.start({ job_id: bad, scene: 'neon-fiber-crystal', frames: 1, price: 1 });
    expect(rec.open).toBe(0);
    rec.start({ job_id: 'ok_job-1', scene: 'neon-fiber-crystal', frames: 1, price: 1 });
    const enc = { ...fixtures.events.frame_encrypted, k: 0 } as JobEvent;
    rec.event('ok_job-1', enc);
    rec.event('ok_job-1', { ...fixtures.events.frame_paid, k: 0 } as JobEvent);
    for (const hash of ['../../etc/passwd', `0x${'AB'.repeat(32)}`, 'ab'.repeat(32), `0x${'ab'.repeat(31)}`]) {
      rec.paid('ok_job-1', 0, hash as Hex, new Uint8Array([1]), Promise.resolve(refsOf(0)));
    }
    // a valid hash that is not the frame's own attempt is refused too
    rec.paid('ok_job-1', 0, `0x${'cd'.repeat(32)}`, new Uint8Array([1]), Promise.resolve(refsOf(0)));
    await rec.close();
    expect(ops.filter((o) => /\/(blobs|refs)\//.test(o))).toEqual([]);
    expect(ops.every((o) => !o.includes('..'))).toBe(true);
  });
});

/** an in-memory disk; `hook` may fail or delay an operation */
function memDisk(hook: (op: string, path: string, data?: string | Uint8Array) => Promise<void> | void = () => {}) {
  const files = new Map<string, string>();
  const ops: string[] = [];
  const fs: ReplayFs = {
    async mkdir(p, rec) {
      ops.push(`mkdir ${p} ${rec}`);
      await hook('mkdir', p);
    },
    async append(p, d) {
      ops.push(`append ${p}`);
      await hook('append', p, d);
      files.set(p, (files.get(p) ?? '') + d);
    },
    async truncate(p, n) {
      ops.push(`truncate ${p}`);
      await hook('truncate', p);
      files.set(p, (files.get(p) ?? '').slice(0, n));
    },
    async write(p, d) {
      ops.push(`write ${p}`);
      await hook('write', p, d);
      files.set(p, String(d));
    },
    async rename(f, t) {
      ops.push(`rename ${f} ${t}`);
      files.set(t, files.get(f)!);
      files.delete(f);
    },
    async remove(p) {
      ops.push(`remove ${p}`);
      files.delete(p);
    },
  };
  return { fs, files, ops };
}
const spec = { job_id: 'jobA', scene: 'neon-fiber-crystal', frames: 1, price: 1 } as const;
const HASH = fixtures.events.frame_encrypted.payment_hash;
const ev = (type: keyof typeof fixtures.events, extra: object = {}) => ({ ...fixtures.events[type], k: 0, ...extra }) as JobEvent;
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('recorder durability', () => {
  afterEach(() => vi.useRealTimers());

  it.each([[false], [true]])('a write that fails in the middle of a line is cut back to the whole lines (truncate fails: %s)', async (cutFails) => {
    let n = 0;
    const logs: string[] = [];
    const d = memDisk(async (op, p, data) => {
      if (op === 'truncate' && cutFails) throw Object.assign(new Error('x'), { code: 'EIO' });
      if (op === 'append' && p.endsWith('events.jsonl') && ++n === 3) {
        d.files.set(p, (d.files.get(p) ?? '') + String(data).slice(0, 7)); // half a line reaches the disk
        throw Object.assign(new Error('x'), { code: 'ENOSPC' });
      }
    });
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, log: (m) => logs.push(m) });
    rec.start(spec);
    for (const t of ['job_state', 'frame_assigned', 'frame_encrypted', 'frame_paid'] as const) rec.event('jobA', ev(t));
    await rec.close();
    const text = d.files.get('/r/jobA/events.jsonl')!;
    if (cutFails) expect(text.endsWith('\n')).toBe(false); // could not be repaired, and the log says so
    else {
      expect(text.endsWith('\n')).toBe(true);
      expect(text.split('\n').filter(Boolean).map((l) => JSON.parse(l).type)).toEqual(['job_state', 'frame_assigned']);
    }
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain(cutFails ? 'cutting the partial line failed: EIO' : 'ENOSPC');
    expect(logs[0]).toContain('marked damaged.json');
    // the record says it is damaged, and nothing was appended after the failure
    expect(JSON.parse(d.files.get('/r/jobA/damaged.json')!)).toMatchObject({ reason: 'ENOSPC', ...(cutFails ? { cut_line: true } : {}) });
    expect(d.ops.filter((o) => o === 'append /r/jobA/events.jsonl')).toHaveLength(3);
  });

  it('a marker that cannot be written is said in the one log line', async () => {
    const logs: string[] = [];
    const d = memDisk((op, p) => {
      if (op === 'append') throw Object.assign(new Error('x'), { code: 'EIO' });
      if (op === 'write' && p.includes('damaged.json')) throw Object.assign(new Error('x'), { code: 'EIO' });
    });
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, log: (m) => logs.push(m) });
    rec.start(spec);
    rec.event('jobA', ev('job_state'));
    await rec.close();
    expect(logs).toEqual(['replay recording of job jobA stopped: EIO; marking damaged.json failed']);
  });

  it('an existing job directory switches that job off with one log line and touches nothing', async () => {
    const logs: string[] = [];
    const d = memDisk((op, p) => {
      if (op === 'mkdir' && p === '/r/jobA') throw Object.assign(new Error('x'), { code: 'EEXIST' });
    });
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, log: (m) => logs.push(m) });
    rec.start(spec);
    rec.event('jobA', ev('job_state'));
    rec.event('jobA', ev('frame_encrypted'));
    await rec.close();
    expect(d.ops).toEqual(['mkdir /r true', 'mkdir /r/jobA false']);
    expect(d.files.size).toBe(0);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('job not recorded');
  });

  it('close() gives up on a write that never completes after 5 seconds', async () => {
    vi.useFakeTimers();
    const d = memDisk((op) => (op === 'write' ? new Promise<void>(() => {}) : undefined));
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs });
    rec.start(spec);
    let closed = false;
    void rec.close().then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(4999);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(closed).toBe(true);
  });

  it('after the end the record closes once nothing is in flight and the quiet period passed; the tail of a late payment is recorded', async () => {
    vi.useFakeTimers();
    const d = memDisk();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, graceMs: 1000, tailMaxMs: 60_000 });
    rec.start(spec);
    rec.event('jobA', ev('frame_encrypted'));
    rec.event('jobA', { type: 'job_state', ts: 1, status: 'cancelled' });
    await vi.advanceTimersByTimeAsync(30_000); // far beyond the old 120 s-style fixed waits relative to the quiet period: the payment is still in flight
    expect(rec.open).toBe(1);
    rec.event('jobA', ev('frame_paid'));
    rec.event('jobA', ev('frame_verified', { verdict: 'PASS' }));
    await vi.advanceTimersByTimeAsync(999);
    expect(rec.open).toBe(1); // quiet period not over
    await vi.advanceTimersByTimeAsync(2);
    expect(rec.open).toBe(0); // closed after the last in-flight event, long before the hard limit
    const types = d.files.get('/r/jobA/events.jsonl')!.split('\n').filter(Boolean).map((l) => JSON.parse(l).type);
    expect(types).toEqual(['frame_encrypted', 'job_state', 'frame_paid', 'frame_verified']);
    expect(d.files.get('/r/jobA/metrics.jsonl')).toBeDefined();
    // an event after the end moves the quiet period
    rec.start({ ...spec, job_id: 'jobC' });
    rec.event('jobC', { type: 'job_state', ts: 1, status: 'done' });
    await vi.advanceTimersByTimeAsync(600);
    rec.event('jobC', ev('balances'));
    await vi.advanceTimersByTimeAsync(600);
    expect(rec.open).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(rec.open).toBe(0);
    // nothing in flight: gone after the quiet period
    rec.start({ ...spec, job_id: 'jobB' });
    rec.event('jobB', { type: 'job_state', ts: 1, status: 'done' });
    await vi.advanceTimersByTimeAsync(1001);
    expect(rec.open).toBe(0);
  });

  it('a payment that never ends is cut at the hard limit, not before', async () => {
    vi.useFakeTimers();
    const d = memDisk();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, graceMs: 1000, tailMaxMs: 5000 });
    rec.start(spec);
    rec.event('jobA', ev('frame_encrypted'));
    rec.event('jobA', { type: 'job_state', ts: 1, status: 'failed' });
    await vi.advanceTimersByTimeAsync(4999);
    expect(rec.open).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(rec.open).toBe(0);
    rec.event('jobA', ev('frame_paid')); // after the close nothing is written
    await flush();
    expect(d.files.get('/r/jobA/events.jsonl')!.split('\n').filter(Boolean)).toHaveLength(2);
  });

  it('a frame encrypted after the end is released unpaid by the core: it does not hold the record open', async () => {
    vi.useFakeTimers();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: memDisk().fs, graceMs: 1000, tailMaxMs: 60_000 });
    rec.start(spec);
    rec.event('jobA', { type: 'job_state', ts: 1, status: 'cancelled' });
    rec.event('jobA', ev('frame_encrypted'));
    await vi.advanceTimersByTimeAsync(1001);
    expect(rec.open).toBe(0);
  });

  it('a first failure on a full disk leaves a marker (an empty one) and removes only the temporary file', async () => {
    const d = memDisk((op, p, data) => {
      if (op === 'append') throw Object.assign(new Error('x'), { code: 'ENOSPC' });
      if (op === 'write' && p.endsWith('damaged.json.tmp')) {
        d.files.set(p, ''); // the file was created and nothing reached it
        throw Object.assign(new Error('x'), { code: 'ENOSPC' });
      }
      void data;
    });
    const logs: string[] = [];
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, log: (m) => logs.push(m) });
    rec.start(spec);
    rec.event('jobA', ev('job_state'));
    await rec.close();
    expect(d.files.has('/r/jobA/damaged.json.tmp')).toBe(false);
    expect(d.files.get('/r/jobA/damaged.json')).toBe('');
    expect(d.ops.filter((o) => o.startsWith('remove'))).toEqual(['remove /r/jobA/damaged.json.tmp']);
    expect(logs[0]).toContain('an empty one was left');
  });

  it('a remove that throws at once is swallowed: close() resolves and the line is logged', async () => {
    const d = memDisk((op, p) => {
      if (op === 'append') throw Object.assign(new Error('x'), { code: 'EIO' });
      if (op === 'write' && p.includes('damaged.json')) throw Object.assign(new Error('x'), { code: 'EIO' });
    });
    const logs: string[] = [];
    const fs = {
      ...d.fs,
      remove: () => {
        throw new Error('sync');
      },
    };
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs, log: (m) => logs.push(m) });
    rec.start(spec);
    rec.event('jobA', ev('job_state'));
    await expect(rec.close()).resolves.toBeUndefined();
    expect(logs).toEqual(['replay recording of job jobA stopped: EIO; marking damaged.json failed']);
  });

  it('a marker that is rewritten later keeps images_cut; a failed rewrite leaves the earlier marker whole', async () => {
    let fail = false;
    const d = memDisk((op, p) => {
      if (fail && op === 'write' && p.includes('damaged.json')) throw Object.assign(new Error('x'), { code: 'ENOSPC' });
    });
    const logs: string[] = [];
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, log: (m) => logs.push(m), jobMaxBytes: 12_000 });
    rec.start(spec);
    rec.event('jobA', ev('frame_encrypted'));
    rec.event('jobA', ev('frame_paid'));
    rec.paid('jobA', 0, HASH, new Uint8Array(20_000), Promise.reject(new Error('x')));
    for (let i = 0; i < 5; i++) await flush();
    const first = JSON.parse(d.files.get('/r/jobA/damaged.json')!);
    expect(first).toMatchObject({ images_cut: true });
    fail = true;
    for (let i = 0; i < 300; i++) rec.event('jobA', ev('frame_assigned'));
    await rec.close();
    expect(JSON.parse(d.files.get('/r/jobA/damaged.json')!)).toEqual(first); // the rewrite failed: the old one stays, whole
    expect(d.files.has('/r/jobA/damaged.json.tmp')).toBe(false);
    expect(d.ops).not.toContain('remove /r/jobA/damaged.json');
    expect(logs.at(-1)).toContain('the earlier one stays');
    expect(logs.at(-1)).toContain('size limit of 13500 bytes');
  });

  it('with the default quiet period an ended job is held for 10 s and then closed', async () => {
    vi.useFakeTimers();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: memDisk().fs });
    rec.start(spec);
    rec.event('jobA', { type: 'job_state', ts: 1, status: 'done' });
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
    expect(rec.open).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(rec.open).toBe(0);
    expect(QUIET_MS).toBe(10_000);
  });

  it('a fast close() leaves no timer pending', async () => {
    vi.useFakeTimers();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: memDisk().fs });
    rec.start(spec);
    await rec.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the state is released only after the queue has drained', async () => {
    vi.useFakeTimers();
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const d = memDisk((op) => (op === 'append' ? gate : undefined));
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, graceMs: 1000 });
    rec.start(spec);
    rec.event('jobA', { type: 'job_state', ts: 1, status: 'done' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(rec.open).toBe(1);
    open();
    await vi.advanceTimersByTimeAsync(10);
    expect(rec.open).toBe(0);
  });

  it('manifest, blob and refs go through a temporary file and a rename; an unpaid or foreign attempt writes nothing', async () => {
    const d = memDisk();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs });
    rec.start(spec);
    rec.event('jobA', ev('frame_encrypted'));
    rec.paid('jobA', 0, HASH, new Uint8Array([1]), Promise.resolve(refsOf(0))); // before frame_paid
    await rec.close();
    expect(d.ops.filter((o) => /\/(blobs|refs)\//.test(o))).toEqual([]);
    const rec2 = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs });
    rec2.start({ ...spec, job_id: 'jobC' });
    rec2.event('jobC', ev('frame_encrypted'));
    rec2.event('jobC', ev('frame_paid'));
    rec2.paid('jobC', 0, HASH, new Uint8Array([1]), Promise.resolve(refsOf(0)));
    await flush();
    await rec2.close();
    const writes = d.ops.filter((o) => o.startsWith('write '));
    expect(writes.length).toBeGreaterThanOrEqual(3);
    for (const w of writes) expect(w.endsWith('.tmp')).toBe(true);
    for (const final of ['/r/jobC/manifest.json', `/r/jobC/blobs/${HASH}.bin`, `/r/jobC/refs/${HASH}.json`]) {
      expect(d.ops.indexOf(`write ${final}.tmp`)).toBeGreaterThanOrEqual(0);
      expect(d.ops.indexOf(`write ${final}.tmp`)).toBeLessThan(d.ops.indexOf(`rename ${final}.tmp ${final}`));
      expect(d.files.has(final)).toBe(true);
    }
  });

  it('an error thrown inside the recorder never reaches the caller', () => {
    const logs: string[] = [];
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: memDisk().fs, log: (m) => logs.push(m) });
    rec.start(spec);
    expect(() => rec.event('jobA', null as unknown as JobEvent)).not.toThrow();
    expect(() => rec.paid('jobA', 0, HASH, undefined, null as unknown as Promise<FrameRefs>)).not.toThrow();
    expect(logs.length).toBeGreaterThan(0);
  });
});

describe('outputs in the record folder', () => {
  afterEach(() => vi.useRealTimers());
  const ZIP = new Uint8Array([80, 75, 3, 4, 9]);
  const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  const ended = (rec: ReturnType<typeof createReplayRecorder>) => rec.event('jobA', ev('job_state', { status: 'done' }));

  it('a late zip and mp4 land whole in the record folder with the served bytes, after the quiet period has passed', async () => {
    vi.useFakeTimers();
    const d = memDisk();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, graceMs: 1000 });
    rec.start(spec);
    ended(rec);
    let late!: (b: Uint8Array) => void;
    rec.output('jobA', 'zip', Promise.resolve(ZIP));
    rec.output('jobA', 'mp4', new Promise((r) => (late = r)));
    await vi.advanceTimersByTimeAsync(5000); // the quiet period is over, the mp4 is still being built
    expect(rec.open).toBe(1);
    late(MP4);
    await vi.advanceTimersByTimeAsync(10);
    expect(d.files.get('/r/jobA/output.zip')).toBe(String(ZIP));
    expect(d.files.get('/r/jobA/output.mp4')).toBe(String(MP4));
    expect(d.ops.indexOf('write /r/jobA/output.mp4.tmp')).toBeLessThan(d.ops.indexOf('rename /r/jobA/output.mp4.tmp /r/jobA/output.mp4'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(rec.open).toBe(0);
  });

  it('no record, no output (undefined or empty) and a stopped record: nothing is written, nothing thrown', async () => {
    const d = memDisk();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs });
    expect(() => rec.output('nope', 'zip', Promise.resolve(ZIP))).not.toThrow();
    rec.start(spec);
    rec.output('jobA', 'zip', Promise.resolve(undefined));
    rec.output('jobA', 'mp4', Promise.resolve(new Uint8Array()));
    rec.output('jobA', 'mp4', Promise.reject(new Error('x')));
    await rec.close();
    expect([...d.files.keys()].filter((f) => f.includes('output.'))).toEqual([]);
    const d2 = memDisk((op, p) => {
      if (op === 'append' && p.endsWith('events.jsonl')) throw Object.assign(new Error('x'), { code: 'EIO' });
    });
    const rec2 = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d2.fs });
    rec2.start(spec);
    rec2.event('jobA', ev('job_state', { status: 'running' }));
    rec2.output('jobA', 'zip', Promise.resolve(ZIP));
    await rec2.close();
    expect(d2.files.has('/r/jobA/output.zip')).toBe(false);
  });

  it('an output over the limit is skipped with one log line and the other files stay as they are', async () => {
    const logs: string[] = [];
    const d = memDisk();
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, log: (m) => logs.push(m), jobMaxBytes: 10 });
    rec.start(spec);
    await flush();
    const before = new Map(d.files);
    rec.output('jobA', 'zip', Promise.resolve(new Uint8Array(11)));
    rec.output('jobA', 'mp4', Promise.resolve(new Uint8Array(10)));
    await rec.close();
    expect(logs.filter((l) => l.includes('output.zip'))).toHaveLength(1);
    expect(d.files.has('/r/jobA/output.zip')).toBe(false);
    expect(d.files.get('/r/jobA/output.mp4')).toBe(String(new Uint8Array(10)));
    for (const [f, c] of before) expect(d.files.get(f)).toBe(c);
    expect(d.files.has('/r/jobA/damaged.json')).toBe(false);
  });

  it('a write that throws is logged, its temporary file removed, and the record goes on', async () => {
    const logs: string[] = [];
    const d = memDisk((op, p) => {
      if (op === 'write' && p.endsWith('output.zip.tmp')) throw Object.assign(new Error('x'), { code: 'ENOSPC' });
    });
    const rec = createReplayRecorder({ dir: '/r', network: fixtures.networkInfo, fs: d.fs, log: (m) => logs.push(m) });
    rec.start(spec);
    rec.output('jobA', 'zip', Promise.resolve(ZIP));
    rec.event('jobA', ev('job_state', { status: 'done' }));
    rec.output('jobA', 'mp4', Promise.resolve(MP4));
    await rec.close();
    expect(logs.filter((l) => l.includes('output.zip'))).toEqual(['replay output.zip of job jobA not written: ENOSPC']);
    expect(d.ops).toContain('remove /r/jobA/output.zip.tmp');
    expect(d.files.get('/r/jobA/output.mp4')).toBe(String(MP4));
    expect(d.files.get('/r/jobA/events.jsonl')).toContain('"done"');
    expect(d.files.has('/r/jobA/damaged.json')).toBe(false);
  });
});
