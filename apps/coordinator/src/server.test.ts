import { createRateLimiter } from './limits.ts';
import { createAnchorQueue } from './l1/anchor-queue.ts';
import { createFakeClock, createFakeL1 } from './l1/fake-l1.ts';
import { parseReputation } from './l1/reputation.ts';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { connect as tcp } from 'node:net';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { RawData } from 'ws';
import { FakeFnn } from '@framemesh/fnn/fixtures';
import type { Fnn } from '@framemesh/fnn';
import { bytesToHex, encodeAad, merkleRoot, encodePng, encryptFrame, invoiceDescription, toBase64 } from '@framemesh/protocol';
import { fixtures } from '@framemesh/protocol/fixtures';
import type { FrameRefs, Hex, JobEvent, Verdict, WorkerId } from '@framemesh/protocol';
import { createFrameBlobs, MAX_BLOB_BYTES } from './blobs.ts';
import { createApiServer } from './server.ts';
import type { ApiOptions } from './server.ts';
import { MAX_REQUEUES } from './core.ts';
import type { Payments } from './core.ts';
import { createPaymentAgent } from './payments.ts';
import { createOutput } from './output.ts';
import { createReferences } from './refs.ts';
import type { RefsJob } from './refs.ts';

const W: WorkerId[] = ['w1', 'w2', 'w3'];
const TOKENS = { w1: 'w1-token-aaaaaaaaaaaa', w2: 'w2-token-bbbbbbbbbbbb', w3: 'w3-token-cccccccccccc' };
const NODES = Object.fromEntries(W.map((w, i) => [w, `0x02${`a${i + 1}`.repeat(32)}`])) as Record<WorkerId, Hex>;
const PRICE = 100_000;
const MAX_FEE = 6_000;
const PREIMAGE = `0x${'22'.repeat(32)}` as Hex;
const NONCE = `0x${'33'.repeat(12)}` as Hex;

// ---- harness ----
const open: { close(): Promise<void> }[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const s of sockets.splice(0)) s.terminate();
  for (const s of open.splice(0)) await s.close();
});

/** a payments port that needs no node: the hash is derived from the invoice string */
function fakePayments() {
  const cfg = {
    verdict: 'PASS' as Verdict,
    hold: undefined as Promise<void> | undefined,
    checks: 0,
    pays: 0,
    /** the next this-many payments fail (after `hold`) */
    failPays: 0,
    /** the next this-many verifications throw (a bug of ours) */
    verifyThrows: 0,
    /** awaited by `check` before it answers (the node is slow) */
    checkGate: undefined as Promise<void> | undefined,
    /** the next this-many checks throw (an RPC error of the Artist node) */
    throws: 0,
    /** when set, a blob that is gone makes the verdict GCM_AUTH_FAIL, as the real agent's would */
    read: undefined as ((a: { job_id: string; k: number; payment_hash: Hex }) => Uint8Array | undefined) | undefined,
    /** verdicts by attempt order, then `verdict` */
    verdicts: [] as Verdict[],
  };
  const payments: Payments = {
    async check(d) {
      cfg.checks++;
      if (cfg.throws-- > 0) throw new Error('node rpc down');
      await cfg.checkGate;
      return { ok: true, payment_hash: `0x${createHash('sha256').update(d.invoice).digest('hex')}` };
    },
    async pay() {
      cfg.pays++;
      await cfg.hold;
      if (cfg.failPays-- > 0) return { ok: false, reason: 'route' };
      return { ok: true, preimage: PREIMAGE, fee: 5, payment_ms: 1 };
    },
    async verify(a) {
      if (cfg.verifyThrows-- > 0) throw new Error('verify bug');
      const gone = cfg.read && !cfg.read(a);
      return { verdict: gone ? 'GCM_AUTH_FAIL' : (cfg.verdicts.shift() ?? cfg.verdict), ssim: 1, tile_score: 1, laplace_ratio: 1, verify_ms: 1 };
    },
  };
  return { cfg, payments };
}
const hashOf = (invoice: string) => `0x${createHash('sha256').update(invoice).digest('hex')}` as Hex;

async function boot(o: Partial<ApiOptions> = {}, pay = fakePayments()) {
  const logs: string[] = [];
  const blobs = o.blobs ?? createFrameBlobs();
  const api = createApiServer({
    payments: pay.payments,
    references: { prepare: async () => {} },
    refs: { get: async (_j, k) => refsOf(k) },
    blobs,
    tokens: TOKENS,
    workerNodes: NODES,
    price: PRICE,
    maxFeeShannons: MAX_FEE,
    log: (m, e) => void logs.push(e === undefined ? m : `${m} ${String(e)}`),
    ...o,
  });
  open.push(api);
  const { port } = await api.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const bearer = (w: WorkerId) => ({ Authorization: `Bearer ${TOKENS[w]}` });
  const post = (path: string, body?: unknown, headers: Record<string, string> = { 'Content-Type': 'application/json' }) =>
    fetch(base + path, { method: 'POST', headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const submit = async (frames = 1, extra: object = {}) => {
    const r = await post('/api/jobs', { scene_id: 'neon-fiber-crystal', frames, ...extra });
    expect(r.status).toBe(200);
    return ((await r.json()) as { job_id: string }).job_id;
  };
  return { api, blobs, logs, port, base, bearer, post, submit, pay };
}
type Harness = Awaited<ReturnType<typeof boot>>;

/** references that always fail, as an unconfigured deployment would have */
const placeholderReferences = {
  async prepare(): Promise<void> {
    throw new Error('references are not configured (placeholder)');
  },
};
const refsOf = (k: number): FrameRefs => ({ k, x: 64, y: 8, ref_png: toBase64(new Uint8Array([1, 2, 3])), tile_png: toBase64(new Uint8Array([4, 5, 6])) });

interface Client {
  ws: WebSocket;
  /** next message, parsed */
  next(): Promise<Record<string, unknown>>;
  /** next message of this type (others are skipped) */
  until(type: string): Promise<Record<string, unknown>>;
  closed: Promise<number>;
  send(m: unknown): void;
}
function client(url: string, opts: ConstructorParameters<typeof WebSocket>[2] = {}): Client {
  const ws = new WebSocket(url, opts);
  sockets.push(ws);
  const inbox: Record<string, unknown>[] = [];
  let wake: (() => void) | undefined;
  ws.on('message', (d: RawData) => (inbox.push(JSON.parse(d.toString())), wake?.()));
  ws.on('error', () => {});
  const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
  const next = async () => {
    while (!inbox.length) await new Promise<void>((r) => (wake = r));
    return inbox.shift()!;
  };
  return {
    ws,
    next,
    async until(type) {
      for (;;) {
        const m = await next();
        if (m.type === type) return m;
      }
    },
    closed,
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
  };
}
const opened = (c: Client) => new Promise<void>((r) => c.ws.once('open', () => r()));

/** a worker socket that has said hello (and got its rogue message) */
async function worker(h: Harness, w: WorkerId) {
  const c = client(`ws://127.0.0.1:${h.port}/ws/worker`);
  await opened(c);
  c.send({ type: 'hello', worker: w, node_id: NODES[w], token: TOKENS[w] });
  expect(await c.next()).toEqual({ type: 'rogue', mode: null });
  return c;
}
const watch = async (h: Harness, job: string) => {
  const c = client(`ws://127.0.0.1:${h.port}/ws/jobs/${job}`);
  await opened(c);
  return c;
};

let seq = 0;
const readyMsg = (job: string, k: number, w: WorkerId, invoice = `inv-${++seq}`) => ({
  type: 'frame_ready', job_id: job, k, nonce: NONCE, aad: encodeAad(job, k, NODES[w]), invoice,
});
const put = (h: Harness, job: string, k: number, w: WorkerId, body: Uint8Array | string = new Uint8Array([9, 9, 9])) =>
  fetch(`${h.base}/api/frames/${job}/${k}`, { method: 'PUT', headers: h.bearer(w), body: body as BodyInit });

/** submit a one-frame job, connect w1, take the assignment */
async function assigned(h: Harness, frames = 1) {
  const job = await h.submit(frames);
  const w1 = await worker(h, 'w1');
  const a = await w1.until('assign');
  return { job, w1, k: a.k as number };
}

// ---------------------------------------------------------------- HTTP
describe('POST /api/jobs', () => {
  it('answers with the contract shape, a random id and the demo scene numbers', async () => {
    const h = await boot();
    const r = await h.post('/api/jobs', { scene_id: 'neon-fiber-crystal' });
    const body = (await r.json()) as Record<string, unknown>;
    expect(r.status).toBe(200);
    expect(Object.keys(body).every((k) => k in fixtures.createJobResponse)).toBe(true);
    expect(body).toMatchObject({ status: 'running' });
    expect(body.job_id).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
    const info = (await (await fetch(`${h.base}/api/jobs/${body.job_id}`)).json()) as Record<string, unknown>;
    expect(info).toMatchObject({ scene: 'neon-fiber-crystal', frames: 24, price: PRICE, verified: 0, verdicts: [] });
    expect(Object.keys(info).sort()).toEqual(Object.keys(fixtures.jobInfo).filter((k) => k !== 'anchor').sort());
    // a second server, as after a restart, never gives the same id
    const h2 = await boot();
    const ids = new Set([body.job_id, await h.submit(), await h2.submit(), await h2.submit()]);
    expect(ids.size).toBe(4);
  });

  it('keeps every frame seed (seed + k) inside the signed 32-bit range; a client seed is refused', async () => {
    for (const pick of [() => 0, (max: number) => max - 1]) {
      const h = await boot({ drawSeed: pick });
      const job = await h.submit(48);
      const w1 = await worker(h, 'w1');
      const seeds: number[] = [];
      for (let k = 0; k < 48; k++) {
        const a = await w1.until('assign');
        seeds.push(a.seed_k as number);
        await put(h, job, k, 'w1');
        w1.send(readyMsg(job, k, 'w1'));
      }
      expect(Math.max(...seeds)).toBeLessThanOrEqual(2 ** 31 - 1);
      expect(Math.min(...seeds)).toBeGreaterThanOrEqual(0);
      expect(seeds.at(-1)! - seeds[0]!).toBe(47);
      expect((await h.post('/api/jobs', { scene_id: 'neon-fiber-crystal', seed: 1 })).status).toBe(400);
    }
  });

  it('queues a second job with position and eta', async () => {
    const h = await boot();
    await h.submit();
    const r = await (await h.post('/api/jobs', { scene_id: 'architectural-loft', frames: 2, price: 50_000 })).json();
    expect(r).toMatchObject({ status: 'queued', position: 1 });
    expect(Object.keys(r).sort()).toEqual(['eta_s', 'job_id', 'position', 'status']);
  });

  it.each([
    ['not JSON', '{'],
    ['a list', '[]'],
    ['null', 'null'],
    ['an unknown field', { scene_id: 'neon-fiber-crystal', extra: 1 }],
    ['no scene', {}],
    ['an unknown scene', { scene_id: 'nope' }],
    ['an inherited scene name', { scene_id: 'constructor' }],
    ['frames 0', { scene_id: 'neon-fiber-crystal', frames: 0 }],
    ['frames 1.5', { scene_id: 'neon-fiber-crystal', frames: 1.5 }],
    ['frames as text', { scene_id: 'neon-fiber-crystal', frames: '3' }],
    ['frames above the scene', { scene_id: 'neon-fiber-crystal', frames: 49 }],
    ['price 0', { scene_id: 'neon-fiber-crystal', price: 0 }],
    ['negative price', { scene_id: 'neon-fiber-crystal', price: -5 }],
    ['price above the limit', { scene_id: 'neon-fiber-crystal', price: 1_000_000_001 }],
    ['price above 2^53', { scene_id: 'neon-fiber-crystal', price: 2 ** 60 }],
    ['a price the fee maximum cannot pay', { scene_id: 'neon-fiber-crystal', price: 200_000 }],
  ])('refuses %s with 400 and no new job', async (_name, body) => {
    const h = await boot();
    const r = await h.post('/api/jobs', body);
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: expect.any(String) });
  });

  it('refuses another content type (415: multipart needs an upload directory, none here) and a big body (413)', async () => {
    const h = await boot();
    expect((await h.post('/api/jobs', '{}', { 'Content-Type': 'multipart/form-data; boundary=x' })).status).toBe(415);
    expect((await h.post('/api/jobs', 'x'.repeat(5000))).status).toBe(413);
  });
});

describe('routing and parsing', () => {
  it('unknown routes are 404, wrong methods 405 with Allow, bad parts 400, extra query 400', async () => {
    const h = await boot();
    const job = await h.submit();
    const get = (p: string, init?: RequestInit) => fetch(h.base + p, init);
    expect((await get('/nope')).status).toBe(404);
    expect((await get('/api/health')).status).toBe(404); // needs the Fiber nodes, none here
    expect((await get(`/api/jobs/${job}/other`)).status).toBe(404);
    expect((await get(`/api/jobs/${job}/pause`)).status).toBe(405);
    expect((await get(`/api/jobs/${job}/pause`)).headers.get('allow')).toBe('POST');
    expect((await get(`/api/jobs/${job}`, { method: 'DELETE' })).status).toBe(405);
    expect((await get('/api/jobs')).status).toBe(405);
    expect((await get('/api/jobs/a%20b')).status).toBe(400);
    expect((await get(`/api/jobs/${'a'.repeat(65)}`)).status).toBe(400);
    expect((await get(`/api/jobs/${job}/refs/01`)).status).toBe(400);
    expect((await get(`/api/jobs/${job}/refs/-1`)).status).toBe(400);
    expect((await get(`/api/jobs/${job}/refs/1e3`)).status).toBe(400);
    expect((await get(`/api/frames/${job}/0?h=0xabc`)).status).toBe(400);
    expect((await get(`/api/frames/${job}/0?h=${'0x' + 'AB'.repeat(32)}`)).status).toBe(400);
    expect((await get(`/api/frames/${job}/0?x=1`)).status).toBe(400);
    expect((await get(`/api/jobs/${job}?x=1`)).status).toBe(400);
    expect((await get('/api/jobs/unknown1')).status).toBe(404);
    expect((await get('/api/jobs/..%2f..%2fetc')).status).toBe(400);
  });

  it('control routes: states, 404 and 409, contract shape', async () => {
    const h = await boot();
    const job = await h.submit();
    const r = await h.post(`/api/jobs/${job}/pause`);
    expect(await r.json()).toEqual({ job_id: job, status: 'paused' });
    expect(Object.keys(fixtures.jobControlResponse).sort()).toEqual(['job_id', 'status']);
    expect((await h.post(`/api/jobs/${job}/pause`)).status).toBe(409);
    expect(await (await h.post(`/api/jobs/${job}/resume`)).json()).toEqual({ job_id: job, status: 'running' });
    expect(await (await h.post(`/api/jobs/${job}/cancel`)).json()).toEqual({ job_id: job, status: 'cancelled' });
    expect((await h.post(`/api/jobs/${job}/resume`)).status).toBe(409);
    expect((await h.post('/api/jobs/nothere/cancel')).status).toBe(404);
  });

  it('a failure inside a route is a plain 500 without stack or paths, and is logged', async () => {
    const pay = fakePayments();
    const h = await boot({ refs: { get: async () => Promise.reject(new Error('boom at /home/secret/dir.ts:1')) } }, pay);
    const { job, w1 } = await assigned(h);
    await put(h, job, 0, 'w1');
    w1.send(readyMsg(job, 0, 'w1'));
    const ev = await watch(h, job);
    await ev.until('frame_verified');
    const r = await fetch(`${h.base}/api/jobs/${job}/refs/0`);
    expect(r.status).toBe(500);
    expect(await r.text()).toBe('{"error":"internal error"}');
    expect(h.logs.join('\n')).toContain('boom');
  });
});

// ---------------------------------------------------------------- blobs
describe('PUT and GET /api/frames/:job/:k', () => {
  it('accepts the ciphertext only from the worker the frame is assigned to', async () => {
    const h = await boot();
    const { job, k } = await assigned(h);
    const body = new Uint8Array([1, 2, 3]);
    expect((await put(h, job, k, 'w1', body)).status).toBe(204);
    expect((await fetch(`${h.base}/api/frames/${job}/${k}`, { method: 'PUT', body })).status).toBe(401);
    expect((await fetch(`${h.base}/api/frames/${job}/${k}`, { method: 'PUT', body, headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await fetch(`${h.base}/api/frames/${job}/${k}`, { method: 'PUT', body, headers: { Authorization: TOKENS.w1 } })).status).toBe(401);
    expect((await put(h, job, k, 'w2', body)).status).toBe(401); // another worker's token on this frame
    expect((await put(h, job, k + 1, 'w1', body)).status).toBe(403); // not its frame
    expect((await put(h, 'otherjob', k, 'w1', body)).status).toBe(403);
    expect((await put(h, job, 0, 'w3', body)).status).toBe(401);
    expect(h.blobs.bytes).toBe(3);
  });

  it('refuses a blob over the cap, by Content-Length and on the stream, and stores nothing', async () => {
    const h = await boot();
    const { job, k } = await assigned(h);
    expect((await put(h, job, k, 'w1', new Uint8Array(MAX_BLOB_BYTES + 1))).status).toBe(413);
    // no Content-Length: chunked body whose size is only known by counting
    const chunks = Readable.from((function* () { for (let i = 0; i < 20; i++) yield Buffer.alloc(1024 * 1024); })());
    const r = await fetch(`${h.base}/api/frames/${job}/${k}`, { method: 'PUT', headers: h.bearer('w1'), body: chunks as never, duplex: 'half' } as RequestInit).catch(() => null);
    if (r) expect(r.status).toBe(413);
    expect(h.blobs.bytes).toBe(0);
    expect((await put(h, job, k, 'w1', new Uint8Array(MAX_BLOB_BYTES))).status).toBe(204);
  });

  it('a reader that stops reading the blob is cut after the idle time', async () => {
    const h = await boot({ blobIdleMs: 20 });
    const { job, w1, k } = await assigned(h);
    const blob = new Uint8Array(MAX_BLOB_BYTES).fill(9);
    expect((await put(h, job, k, 'w1', blob)).status).toBe(204);
    h.pay.cfg.hold = new Promise(() => {});
    w1.send(readyMsg(job, k, 'w1', 'inv-A'));
    await (await watch(h, job)).until('frame_encrypted');
    const url = `/api/frames/${job}/${k}`;
    // asks, then reads nothing until the idle time has long passed. (A normal read is covered by the tests above with the
    // default limit: under a 20 ms limit one stall of the test process would cut an honest reader too.)
    const sock = tcp(h.port, '127.0.0.1', () => {
      sock.write(`GET ${url} HTTP/1.1\r\nHost: x\r\n\r\n`);
      sock.pause();
    });
    sock.on('error', () => {});
    await new Promise((r) => setTimeout(r, 200));
    let got = 0;
    const ended = new Promise<void>((r) => sock.on('close', () => r()));
    sock.on('data', (d) => (got += d.length));
    sock.resume();
    await ended;
    expect(got).toBeLessThan(blob.length);
  });

  it('a blob of any other length than PNG + 16 is accepted as is, bound at frame_ready and served by hash', async () => {
    const h = await boot();
    const { job, w1, k } = await assigned(h);
    const blob = new Uint8Array([7, 7, 7, 7, 7]);
    expect((await put(h, job, k, 'w1', blob)).status).toBe(204);
    expect((await fetch(`${h.base}/api/frames/${job}/${k}`)).status).toBe(404); // not an attempt yet
    h.pay.cfg.hold = new Promise(() => {});
    const ready = readyMsg(job, k, 'w1', 'inv-A');
    w1.send(ready);
    const ev = await watch(h, job);
    const enc = await ev.until('frame_encrypted');
    expect(enc.payment_hash).toBe(hashOf('inv-A'));
    for (const url of [`/api/frames/${job}/${k}`, `/api/frames/${job}/${k}?h=${hashOf('inv-A')}`]) {
      const r = await fetch(h.base + url);
      expect(r.headers.get('content-type')).toBe('application/octet-stream');
      expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([...blob]);
    }
    expect((await fetch(`${h.base}/api/frames/${job}/${k}?h=0x${'11'.repeat(32)}`)).status).toBe(404);
    // a later PUT cannot change what frame_ready tied to the attempt
    await put(h, job, k, 'w1', new Uint8Array([1]));
    expect([...new Uint8Array(await (await fetch(`${h.base}/api/frames/${job}/${k}`)).arrayBuffer())]).toEqual([...blob]);
    // an empty blob is "as is" too
    expect((await put(h, job, k, 'w1', new Uint8Array(0))).status).toBe(204);
  });

  it('frame_ready without an uploaded blob is refused: nothing is checked or paid, the frame is assigned again', async () => {
    const h = await boot();
    const { job, w1, k } = await assigned(h);
    w1.send(readyMsg(job, k, 'w1'));
    const again = await w1.until('assign');
    expect(again).toMatchObject({ job_id: job, k });
    expect(h.pay.cfg.checks).toBe(0);
    expect(h.api.coordinator.history(job).map((e) => e.type)).toEqual(['job_state', 'frame_assigned', 'frame_assigned']);
  });

  it('frame_ready for a frame that is not the worker\'s own is ignored', async () => {
    const h = await boot();
    const { job, w1 } = await assigned(h, 2);
    await put(h, job, 0, 'w1');
    w1.send(readyMsg(job, 1, 'w1'));
    w1.send(readyMsg('otherjob', 0, 'w1'));
    await new Promise((r) => setTimeout(r, 50));
    expect(h.pay.cfg.checks).toBe(0);
  });
});

describe('refs and keys stay closed until frame_paid', () => {
  it('refs are 404 while the payment is open and open after frame_paid; no key leaves before', async () => {
    const h = await boot();
    const { job, w1, k } = await assigned(h);
    let release!: () => void;
    h.pay.cfg.hold = new Promise((r) => (release = r));
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-R'));
    const ev = await watch(h, job);
    const seen: Record<string, unknown>[] = [];
    const enc = await ev.until('frame_encrypted');
    seen.push(enc);
    const hash = enc.payment_hash as string;
    for (const q of ['', `?h=${hash}`]) expect((await fetch(`${h.base}/api/jobs/${job}/refs/${k}${q}`)).status).toBe(404);
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/${k}?h=0x${'00'.repeat(32)}`)).status).toBe(404);
    const late = await watch(h, job); // a browser that connects now gets history without any key
    const history = [await late.next(), await late.next(), await late.next()];
    expect(JSON.stringify([...history, ...seen])).not.toContain(PREIMAGE.slice(2));
    expect(h.logs.join('\n')).not.toContain(PREIMAGE.slice(2));
    release();
    const paid = await ev.until('frame_paid');
    expect(paid.preimage).toBe(PREIMAGE);
    const r = await fetch(`${h.base}/api/jobs/${job}/refs/${k}?h=${hash}`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(refsOf(k));
    expect(Object.keys(refsOf(k)).sort()).toEqual(Object.keys(fixtures.frameRefs).sort());
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/${k}`)).status).toBe(200);
    expect(h.logs.join('\n')).not.toContain(PREIMAGE.slice(2));
  });
});

describe('GET /api/jobs/:id/scene', () => {
  it('needs the token of a worker that holds a frame of the job; 404 without a stored scene', async () => {
    const stored = new Map([['x', 'scene-bytes']]);
    const h = await boot({
      scenes: { open: async (id) => (stored.has(id) ? { size: 11, body: Readable.from([Buffer.from(stored.get(id)!)]) } : undefined) },
    });
    const { job } = await assigned(h);
    const url = `${h.base}/api/jobs/${job}/scene`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { Authorization: 'Bearer nope' } })).status).toBe(401);
    expect((await fetch(url, { headers: h.bearer('w2') })).status).toBe(403);
    expect((await fetch(url, { headers: h.bearer('w1') })).status).toBe(404); // nothing stored for this job
    stored.set(job, 'scene-bytes');
    const r = await fetch(url, { headers: h.bearer('w1') });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('scene-bytes');
  });
  it('without a scene store the answer is 404', async () => {
    const h = await boot();
    const { job } = await assigned(h);
    expect((await fetch(`${h.base}/api/jobs/${job}/scene`, { headers: h.bearer('w1') })).status).toBe(404);
  });
});

// ---------------------------------------------------------------- /ws/worker
describe('/ws/worker', () => {
  const url = (h: Harness) => `ws://127.0.0.1:${h.port}/ws/worker`;

  it('a wrong or malformed Authorization header is 401 before the upgrade completes', async () => {
    const h = await boot();
    for (const authorization of ['Bearer wrong', 'Basic x', 'Bearer', `Bearer ${TOKENS.w1} x`]) {
      const status = await new Promise<number>((res) => {
        const ws = new WebSocket(url(h), { headers: { authorization } });
        sockets.push(ws);
        ws.on('unexpected-response', (_req, r) => res(r.statusCode ?? 0));
        ws.on('open', () => res(101));
        ws.on('error', () => {});
      });
      expect(status).toBe(401);
    }
  });

  it('hello checks the token (no header: the worker client cannot set one) and binds the socket to its worker', async () => {
    const h = await boot();
    const hello = (m: object) => async () => {
      const c = client(url(h));
      await opened(c);
      c.send({ type: 'hello', worker: 'w1', node_id: NODES.w1, token: TOKENS.w1, ...m });
      return c.closed;
    };
    expect(await hello({ token: 'wrong' })()).toBe(1008);
    expect(await hello({ token: TOKENS.w2 })()).toBe(1008); // another worker's token claims w1
    expect(await hello({ worker: 'w2' })()).toBe(1008); // w1's token claims w2
    expect(await hello({ node_id: NODES.w2 })()).toBe(1008); // not w1's node
    expect(await hello({ extra: 1 })()).toBe(1008); // not a hello
    const bad = client(url(h));
    await opened(bad);
    bad.send({ type: 'frame_error', job_id: 'j', k: 0, error: 'x' });
    expect(await bad.closed).toBe(1008); // anything before hello
    expect(h.logs.join('\n')).not.toContain(TOKENS.w1);
    expect(h.logs.join('\n')).not.toContain('wrong');
  });

  it('a valid header gets in; its hello must name the same worker', async () => {
    const h = await boot();
    const c = client(url(h), { headers: h.bearer('w2') });
    await opened(c);
    c.send({ type: 'hello', worker: 'w1', node_id: NODES.w1, token: TOKENS.w1 });
    expect(await c.closed).toBe(1008);
    const ok = client(url(h), { headers: h.bearer('w2') });
    await opened(ok);
    ok.send({ type: 'hello', worker: 'w2', node_id: NODES.w2, token: TOKENS.w2 });
    expect(await ok.next()).toEqual({ type: 'rogue', mode: null });
  });

  it('closes on bad JSON, a message that is not the contract\'s, binary and an oversize message', async () => {
    const h = await boot();
    for (const [payload, code] of [['{', 1008], ['{"type":"nope"}', 1008], ['[]', 1008], ['x'.repeat(5000), 1009]] as const) {
      const w = await worker(h, 'w1');
      w.ws.send(payload);
      expect(await w.closed).toBe(code);
    }
    const w = await worker(h, 'w1');
    w.ws.send(Buffer.from([1, 2, 3]));
    expect(await w.closed).toBe(1003);
    const v = await worker(h, 'w1');
    v.send({ type: 'hello', worker: 'w1', node_id: NODES.w1, token: TOKENS.w1 });
    expect(await v.closed).toBe(1008); // a second hello
    const f = await worker(h, 'w1');
    f.send({ ...readyMsg('job', 0, 'w1'), invoice: 'i'.repeat(3000) });
    expect(await f.closed).toBe(1008); // the invoice is longer than the agent accepts
  });

  it('a second connection of a worker is refused and the first keeps working', async () => {
    const h = await boot();
    const first = await worker(h, 'w1');
    const second = client(url(h));
    await opened(second);
    second.send({ type: 'hello', worker: 'w1', node_id: NODES.w1, token: TOKENS.w1 });
    expect(await second.closed).toBe(1008);
    const headered = new Promise<number>((res) => {
      const ws = new WebSocket(url(h), { headers: h.bearer('w1') });
      sockets.push(ws);
      ws.on('unexpected-response', (_r, r) => res(r.statusCode ?? 0));
      ws.on('error', () => {});
    });
    expect(await headered).toBe(409);
    await h.submit();
    expect((await first.until('assign')).type).toBe('assign');
  });

  it('an assignment goes only to a worker that said hello; the rogue mode comes first, after every hello', async () => {
    const h = await boot();
    const job = await h.submit(2);
    const c = client(url(h));
    await opened(c);
    await new Promise((r) => setTimeout(r, 30));
    expect(h.api.coordinator.history(job).map((e) => e.type)).toEqual(['job_state']); // not assigned before hello
    h.api.setRogue('w1', 'garbage');
    c.send({ type: 'hello', worker: 'w1', node_id: NODES.w1, token: TOKENS.w1 });
    expect(await c.next()).toEqual({ type: 'rogue', mode: 'garbage' });
    expect(await c.next()).toMatchObject({ type: 'assign', job_id: job, k: 0, spp: 12, res: { width: 384, height: 216 }, scene: 'neon-fiber-crystal', price: PRICE });
    c.ws.close();
    await c.closed;
    const again = client(url(h));
    await opened(again);
    again.send({ type: 'hello', worker: 'w1', node_id: NODES.w1, token: TOKENS.w1 });
    expect(await again.next()).toEqual({ type: 'rogue', mode: 'garbage' });
  });

  it('POST /api/demo/rogue arms a connected worker (w2 by default), echoes the body, refuses bad input', async () => {
    const h = await boot();
    const c = await worker(h, 'w2');
    const r = await h.post('/api/demo/rogue', { mode: 'wrong_key' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ worker: 'w2', mode: 'wrong_key' });
    expect(await c.next()).toEqual({ type: 'rogue', mode: 'wrong_key' });
    expect(await (await h.post('/api/demo/rogue', { worker: 'w2', mode: null })).json()).toEqual({ worker: 'w2', mode: null });
    expect(await c.next()).toEqual({ type: 'rogue', mode: null });
    expect((await h.post('/api/demo/rogue', { worker: 'w9', mode: 'garbage' })).status).toBe(400);
    expect((await h.post('/api/demo/rogue', { worker: 'w1', mode: 'bogus' })).status).toBe(400);
    expect((await h.post('/api/demo/rogue', { worker: 'w1' })).status).toBe(400);
    expect((await h.post('/api/demo/rogue', 'x', { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await h.post('/api/demo/rogue', '{not json')).status).toBe(400);
    expect((await h.post('/api/demo/rogue', 'null')).status).toBe(400);
    expect((await h.post('/api/demo/rogue', '"w1"')).status).toBe(400);
    expect((await h.post('/api/demo/rogue', JSON.stringify({ mode: 'garbage', pad: 'x'.repeat(10_000) }))).status).toBe(413);
    expect((await fetch(`${h.base}/api/demo/rogue`)).status).toBe(405);
    expect((await h.post('/api/demo/rogue?x=1', { mode: null })).status).toBe(400);
    expect((await h.post('/api/demo/rogue', { mode: null })).status).toBe(200); // the server still answers
  });

  it('POST /api/demo/rogue is rate limited per client in its own bucket', async () => {
    const h = await boot({ rateLimit: createRateLimiter({ max: 2, windowMs: 60_000 }) });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await h.post('/api/demo/rogue', { mode: null })).status);
    expect(statuses).toEqual([200, 200, 429]);
    expect((await h.post('/api/jobs', { scene_id: 'neon-fiber-crystal', frames: 1 })).status).toBe(200); // jobs keep their own bucket
  });

  it('ROGUE_ROUTE off: POST and GET answer like an unknown path and nothing is armed', async () => {
    const h = await boot({ rogueRoute: false });
    const c = await worker(h, 'w2');
    const unknown = await fetch(`${h.base}/api/nope`);
    const post = await h.post('/api/demo/rogue', { worker: 'w2', mode: 'garbage' });
    const get = await fetch(`${h.base}/api/demo/rogue`);
    expect([unknown.status, post.status, get.status]).toEqual([404, 404, 404]);
    const body = await unknown.text();
    expect(await post.text()).toBe(body);
    expect(await get.text()).toBe(body);
    expect(h.logs.filter((l) => l.includes('rogue'))).toEqual([]);
    await c.ws.close();
  });

  it('every arming and reset is logged with worker, mode and source, and no client address', async () => {
    const h = await boot();
    await worker(h, 'w2');
    await h.post('/api/demo/rogue', { worker: 'w2', mode: 'upscale' });
    await h.post('/api/demo/rogue', { worker: 'w2', mode: null });
    expect(h.logs.filter((l) => l.includes('rogue'))).toEqual(['rogue mode of w2 armed: upscale (request)', 'rogue mode of w2 reset (request)']);
    expect(h.logs.join('\n')).not.toMatch(/127\.0\.0\.1|::1/);
  });

  it('at most one worker is armed: arming w2 clears w1', async () => {
    const h = await boot();
    const a = await worker(h, 'w1');
    const b = await worker(h, 'w2');
    await h.post('/api/demo/rogue', { worker: 'w1', mode: 'garbage' });
    expect(await a.next()).toEqual({ type: 'rogue', mode: 'garbage' });
    const r = await h.post('/api/demo/rogue', { worker: 'w2', mode: 'wrong_key' });
    expect(await r.json()).toEqual({ worker: 'w2', mode: 'wrong_key' });
    expect(await a.next()).toEqual({ type: 'rogue', mode: null });
    expect(await b.next()).toEqual({ type: 'rogue', mode: 'wrong_key' });
    expect(h.logs.filter((l) => l.includes('rogue'))).toEqual([
      'rogue mode of w1 armed: garbage (request)', 'rogue mode of w1 reset (request)', 'rogue mode of w2 armed: wrong_key (request)',
    ]);
  });

  /** fakes the timers the rogue idle reset uses; `setTimeout` and `clearTimeout` together, or a cancellation is not seen */
  const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const rogueLogs = (h: { logs: string[] }) => h.logs.filter((l) => l.includes('rogue'));

  it('an armed mode nobody used is cleared after rogueIdleMs, not before (fake timers)', async () => {
    const h = await boot({ rogueIdleMs: 1000 });
    const c = await worker(h, 'w2');
    fakeTimers();
    try {
      await h.post('/api/demo/rogue', { mode: 'garbage' });
      expect(await c.next()).toEqual({ type: 'rogue', mode: 'garbage' });
      await vi.advanceTimersByTimeAsync(999);
      expect(h.logs.some((l) => l.includes('reset'))).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await c.next()).toEqual({ type: 'rogue', mode: null });
      expect(h.logs).toContain('rogue mode of w2 reset (automatic)');
    } finally {
      vi.useRealTimers();
    }
  });

  it('the idle timer is cancelled when a request clears the mode: the worker gets no second reset (fake timers)', async () => {
    const h = await boot({ rogueIdleMs: 1000 });
    const c = await worker(h, 'w2');
    fakeTimers();
    try {
      await h.post('/api/demo/rogue', { mode: 'garbage' });
      expect(await c.next()).toEqual({ type: 'rogue', mode: 'garbage' });
      await h.post('/api/demo/rogue', { mode: null });
      expect(await c.next()).toEqual({ type: 'rogue', mode: null });
      await vi.advanceTimersByTimeAsync(5000);
      h.api.setRogue('w2', 'upscale'); // the next message the worker gets must be this, not a stale reset
      expect(await c.next()).toEqual({ type: 'rogue', mode: 'upscale' });
      expect(rogueLogs(h).filter((l) => l.includes('automatic'))).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a mode a job consumed (circuit breaker) cancels the idle timer: no further message to the worker (fake timers)', async () => {
    const h = await boot({ rogueIdleMs: 1000 });
    const job = await h.submit(2);
    const b = await worker(h, 'w1');
    fakeTimers();
    try {
      await h.post('/api/demo/rogue', { worker: 'w1', mode: 'upscale' });
      expect(await b.until('rogue')).toEqual({ type: 'rogue', mode: 'upscale' });
      h.pay.cfg.verdict = 'SSIM_FAIL';
      await put(h, job, 0, 'w1');
      b.send(readyMsg(job, 0, 'w1'));
      expect(await b.until('rogue')).toEqual({ type: 'rogue', mode: null });
      await vi.advanceTimersByTimeAsync(5000);
      h.api.setRogue('w1', 'garbage');
      expect(await b.until('rogue')).toEqual({ type: 'rogue', mode: 'garbage' }); // not a stale null
    } finally {
      vi.useRealTimers();
    }
  });

  it('arming the same worker again restarts the time: the stale timer does not cut the new mode short (fake timers)', async () => {
    const h = await boot({ rogueIdleMs: 1000 });
    const c = await worker(h, 'w2');
    fakeTimers();
    try {
      await h.post('/api/demo/rogue', { mode: 'garbage' });
      expect(await c.next()).toEqual({ type: 'rogue', mode: 'garbage' });
      await vi.advanceTimersByTimeAsync(600);
      await h.post('/api/demo/rogue', { mode: 'upscale' });
      expect(await c.next()).toEqual({ type: 'rogue', mode: 'upscale' });
      await vi.advanceTimersByTimeAsync(600); // 1200 after the first arming, 600 after the second
      expect(h.logs.some((l) => l.includes('reset'))).toBe(false);
      await vi.advanceTimersByTimeAsync(400);
      expect(await c.next()).toEqual({ type: 'rogue', mode: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('close() leaves no idle timer that fires afterwards, and arming during the shutdown does nothing (fake timers)', async () => {
    const h = await boot({ rogueIdleMs: 1000 });
    const c = await worker(h, 'w2');
    fakeTimers();
    try {
      await h.post('/api/demo/rogue', { mode: 'garbage' });
      expect(await c.next()).toEqual({ type: 'rogue', mode: 'garbage' });
      c.ws.pause(); // the client never answers the close frame: the 500 ms grace stays open
      const closing = h.api.close();
      expect((await h.post('/api/demo/rogue', { worker: 'w1', mode: 'upscale' })).status).toBe(503);
      h.api.setRogue('w1', 'upscale');
      await vi.advanceTimersByTimeAsync(600);
      await closing;
      await vi.advanceTimersByTimeAsync(5000);
      expect(rogueLogs(h)).toEqual(['rogue mode of w2 armed: garbage (request)']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a rogue request whose body is still being read when close() begins is answered 503 and arms nothing (fake timers)', async () => {
    // the rate limiter is asked once the handler has started and before it reads the body: the test waits for that call, no sleep
    let reached!: () => void;
    const handlerStarted = new Promise<void>((r) => (reached = r));
    const h = await boot({ rogueIdleMs: 1000, rateLimit: { take: () => (reached(), true) } });
    const c = await worker(h, 'w2');
    c.ws.pause(); // holds the shutdown grace open
    const sock = tcp(h.port, '127.0.0.1');
    const reply = new Promise<string>((r) => {
      let got = '';
      sock.on('data', (d) => (got += d.toString()));
      sock.on('close', () => r(got));
    });
    sock.write('POST /api/demo/rogue HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 18\r\nConnection: close\r\n\r\n{"mode"');
    await handlerStarted; // the handler is now reading the body
    fakeTimers();
    try {
      const closing = h.api.close();
      sock.write(':"garbage"}');
      expect(await reply).toMatch(/^HTTP\/1\.1 503 /);
      await vi.advanceTimersByTimeAsync(600);
      await closing;
      expect(rogueLogs(h)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a disconnect puts the frame back; the rogue mode is cleared after a ban', async () => {
    const h = await boot();
    const job = await h.submit(2);
    const a = await worker(h, 'w1');
    expect(await a.until('assign')).toMatchObject({ k: 0 });
    a.ws.close();
    await a.closed;
    await new Promise((r) => setTimeout(r, 30)); // the server learns of the close a moment after the client
    const b = await worker(h, 'w1');
    expect(await b.until('assign')).toMatchObject({ job_id: job, k: 0 });
    // the engine re-queued the frame by itself on disconnect (no ban)
    expect(h.api.coordinator.history(job).some((e) => e.type === 'circuit_breaker')).toBe(false);
    h.api.setRogue('w1', 'upscale');
    expect(await b.next()).toEqual({ type: 'rogue', mode: 'upscale' });
    h.pay.cfg.verdict = 'SSIM_FAIL';
    await put(h, job, 0, 'w1');
    b.send(readyMsg(job, 0, 'w1'));
    expect(await b.until('rogue')).toEqual({ type: 'rogue', mode: null });
    b.ws.close();
    await b.closed;
    await new Promise((r) => setTimeout(r, 30));
    await worker(h, 'w1'); // a new hello gets null now (the helper checks it)
  });

  it('a socket that never says hello is closed (fake timers)', async () => {
    const h = await boot({ helloTimeoutMs: 1000 });
    const c = client(url(h));
    await opened(c);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    await vi.advanceTimersByTimeAsync(1001);
    vi.useRealTimers();
    expect(await c.closed).toBe(1008);
  });

  it('heartbeat: a worker that does not answer pings is cut (fake timers)', async () => {
    const h = await boot({ heartbeatMs: 1000 });
    const c = client(url(h), { autoPong: false });
    await opened(c);
    vi.useFakeTimers({ toFake: ['setInterval'] });
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    await c.closed;
  });
});

// ---------------------------------------------------------------- balances events through the server
describe('balances events of a job', () => {
  /** the five fake nodes with four channels; the hub's list_channels calls are counted */
  function fiberRig() {
    const net = new FakeFnn();
    const roles = ['artist', 'hub', ...W] as const;
    const raw = Object.fromEntries(roles.map((r) => [r, net.addNode(r)])) as Record<(typeof roles)[number], Fnn>;
    const chans = [
      { from: 'artist', to: 'hub', id: net.addChannel('artist', 'hub', { a: 500, b: 0 }) },
      ...W.map((w) => ({ from: 'hub', to: w, id: net.addChannel('hub', w, { a: 0, b: 7 }) })),
    ];
    const hubReads = { n: 0 };
    const nodes = { ...raw, hub: { ...raw.hub, list_channels: (r?: Parameters<Fnn['list_channels']>[0]) => (hubReads.n++, raw.hub.list_channels(r)), list_peers: () => raw.hub.list_peers(), node_info: () => raw.hub.node_info() } as Fnn };
    const network = {
      nodes: roles.map((r) => ({ role: r, node_id: net.nodeId(r) })),
      channels: chans.map((c) => ({ channel_id: c.id, from: c.from, to: c.to, funding_tx: `0x${'11'.repeat(32)}`, capacity: 0, local_balance: 0, remote_balance: 0, fee_ppm: 0, ready: true })),
      hub_peers: [],
      explorer_tx_url: 'x/{tx}',
    } as unknown as NonNullable<ApiOptions['fiber']>['network'];
    return { fiber: { nodes, network, artistMinBalance: 1, hubWorkerMinBalance: 1, blenderOk: () => true }, hubReads };
  }
  /** every event of the job from the first one (the listener is on before the socket opens) */
  const collect = async (h: Harness, job: string) => {
    const c = client(`ws://127.0.0.1:${h.port}/ws/jobs/${job}`);
    const seen: Record<string, unknown>[] = [];
    c.ws.on('message', (d: RawData) => seen.push(JSON.parse(d.toString())));
    await opened(c);
    return seen;
  };
  const count = (seen: Record<string, unknown>[]) => seen.filter((e) => e.type === 'balances').length;

  it('one after the start, one after each frame_paid and one at the end, each read once', async () => {
    const { fiber, hubReads } = fiberRig();
    const h = await boot({ fiber });
    const job = await h.submit(2);
    const seen = await collect(h, job);
    await vi.waitFor(() => expect(count(seen)).toBe(1)); // the start
    const w1 = await worker(h, 'w1');
    for (let n = 0; n < 2; n++) {
      const a = await w1.until('assign');
      await put(h, job, a.k as number, 'w1');
      w1.send(readyMsg(job, a.k as number, 'w1'));
      await vi.waitFor(() => expect(seen.filter((e) => e.type === 'frame_paid')).toHaveLength(n + 1));
      if (n === 0) await vi.waitFor(() => expect(count(seen)).toBe(2)); // after the first payment alone
    }
    await vi.waitFor(() => expect(seen.some((e) => e.type === 'job_done')).toBe(true));
    await vi.waitFor(() => expect(count(seen)).toBe(4));
    await new Promise((r) => setTimeout(r, 50));
    expect(count(seen)).toBe(4);
    expect(hubReads.n).toBe(4);
    const types = seen.map((e) => e.type);
    const after = (t: string, i: number) => types.indexOf('balances', types.indexOf(t, i) + 1);
    const firstPaid = types.indexOf('frame_paid');
    expect(after('frame_paid', 0)).toBeGreaterThan(firstPaid);
    const secondPaid = types.indexOf('frame_paid', firstPaid + 1);
    expect(types.indexOf('balances', secondPaid + 1)).toBeGreaterThan(secondPaid);
    const done = types.findIndex((t, i) => t === 'job_state' && (seen[i] as { status: string }).status === 'done');
    expect(types.lastIndexOf('balances')).toBeGreaterThan(done);
    expect(seen.find((e) => e.type === 'balances')).toMatchObject({ artist: 500, hub: 0, workers: { w1: 7, w2: 7, w3: 7 } });
  });

  it('a job that ends failed gets its last balances event too', async () => {
    const { fiber, hubReads } = fiberRig();
    const h = await boot({ fiber });
    const job = await h.submit(1);
    const seen = await collect(h, job);
    // every worker faults 3 times and is excluded in turn (w1, w2 alternate while both are eligible, then w3): the job ends failed
    const ws = [await worker(h, 'w1'), await worker(h, 'w2'), await worker(h, 'w3')];
    for (const i of [0, 1, 0, 1, 0, 1, 2, 2, 2]) {
      const a = await ws[i]!.until('assign');
      ws[i]!.send({ type: 'frame_error', job_id: job, k: a.k, error: 'boom' });
    }
    await vi.waitFor(() => expect(seen.some((e) => e.type === 'job_state' && e.status === 'failed')).toBe(true));
    await vi.waitFor(() => expect(count(seen)).toBe(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(count(seen)).toBe(2);
    expect(hubReads.n).toBe(2);
    const types = seen.map((e) => e.type);
    expect(types.lastIndexOf('balances')).toBeGreaterThan(seen.findIndex((e) => e.status === 'failed'));
  });
});

// ---------------------------------------------------------------- /ws/jobs/:id
describe('/ws/jobs/:id', () => {
  it('history on connect, then live events, in the contract shapes', async () => {
    const h = await boot();
    const job = await h.submit();
    const first = await watch(h, job);
    expect(await first.next()).toMatchObject({ type: 'job_state', status: 'running' });
    const w1 = await worker(h, 'w1');
    await w1.until('assign');
    const second = await watch(h, job); // connects later: same history
    expect((await second.next()).type).toBe('job_state');
    expect(await second.next()).toMatchObject({ type: 'frame_assigned', k: 0, worker: 'w1' });
    expect(await first.next()).toMatchObject({ type: 'frame_assigned', k: 0, worker: 'w1' });
    await put(h, job, 0, 'w1');
    w1.send(readyMsg(job, 0, 'w1', 'inv-S'));
    const order: string[] = [];
    for (;;) {
      const e = await first.next();
      order.push(e.type as string);
      const fx = fixtures.events[e.type as JobEvent['type']] as unknown as Record<string, unknown>;
      expect(Object.keys(e).filter((k) => !['position', 'eta_s'].includes(k)).sort()).toEqual(Object.keys(fx).filter((k) => !['position', 'eta_s'].includes(k)).sort());
      expect(typeof e.ts).toBe('number');
      if (e.type === 'job_done') break;
    }
    expect(order).toEqual(['frame_encrypted', 'frame_paid', 'frame_verified', 'job_state', 'job_done']);
  });

  it('an unknown or malformed job is refused before the upgrade; a message from the browser closes the socket', async () => {
    const h = await boot();
    const job = await h.submit();
    for (const [path, status] of [['/ws/jobs/nothere', 404], ['/ws/jobs/a%20b', 400], [`/ws/jobs/${job}?x=1`, 400], ['/ws/other', 404]] as const) {
      const got = await new Promise<number>((res) => {
        const ws = new WebSocket(`ws://127.0.0.1:${h.port}${path}`);
        sockets.push(ws);
        ws.on('unexpected-response', (_r, r) => res(r.statusCode ?? 0));
        ws.on('error', () => {});
      });
      expect(got).toBe(status);
    }
    const c = await watch(h, job);
    await c.next();
    c.send('hi');
    expect(await c.closed).toBe(1008);
  });

  it('a client that does not read is dropped: the engine is not blocked and keeps no queue for it', async () => {
    const h = await boot({ maxBufferedBytes: 64 * 1024 });
    const job = await h.submit();
    // a raw client: it finishes the handshake and then never reads
    const raw = await new Promise<Socket>((res) => {
      const s = tcp(h.port, '127.0.0.1', () => {
        s.write(`GET /ws/jobs/${job} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${Buffer.from('the sample nonce').toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
        res(s);
      });
      s.pause();
    });
    await new Promise((r) => setTimeout(r, 50));
    const other = await h.submit(); // queued behind the first job; its sockets must stay unaffected
    const t0 = Date.now();
    const invoice = 'x'.repeat(64 * 1024);
    for (let i = 0; i < 300; i++) {
      h.api.coordinator.publish(job, { type: 'frame_encrypted', k: 0, worker: 'w1', invoice, payment_hash: `0x${'11'.repeat(32)}`, nonce: NONCE, aad: 'a' });
    }
    expect(Date.now() - t0).toBeLessThan(5000); // publishing never waits for a reader
    await new Promise<void>((r) => (raw.on('close', () => r()), raw.on('error', () => r()), raw.resume())); // the server cut it
    const fine = await watch(h, other);
    expect((await fine.next()).type).toBe('job_state');
  });

  it('heartbeat: a browser that does not answer pings is cut (fake timers)', async () => {
    const h = await boot({ heartbeatMs: 1000 });
    const job = await h.submit();
    const c = client(`ws://127.0.0.1:${h.port}/ws/jobs/${job}`, { autoPong: false });
    await opened(c);
    vi.useFakeTimers({ toFake: ['setInterval'] });
    await vi.advanceTimersByTimeAsync(3000);
    vi.useRealTimers();
    await c.closed;
  });

  it('close() ends open sockets with 1001', async () => {
    const h = await boot();
    const job = await h.submit();
    const c = await watch(h, job);
    const w = await worker(h, 'w1');
    await h.api.close();
    expect(await c.closed).toBe(1001);
    expect(await w.closed).toBe(1001);
  });
});

// ---------------------------------------------------------------- the whole way
describe('a whole job through the real engine, payment agent, in-memory node and a scripted worker', () => {
  const DIR = join(import.meta.dirname, '../../../packages/protocol/test/vectors');
  const vectors = JSON.parse(readFileSync(join(DIR, 'vectors.json'), 'utf8')) as { name: string; frame: string; ref: string; tile: string; x: number; y: number }[];
  const honest = vectors.find((v) => v.name === 'neon-fiber-crystal honest')!;
  const file = (f: string) => new Uint8Array(readFileSync(join(DIR, f)));

  it('submit, assign, upload, frame_ready, payment, verdict, frame_paid; refs open only then', async () => {
    const fake = new FakeFnn({ autoSettle: false });
    const artist = fake.addNode('artist');
    fake.addNode('hub', { fee_ppm: 50_000 });
    const nodes = Object.fromEntries(W.map((w) => [w, fake.addNode(w)])) as Record<WorkerId, Fnn>;
    fake.addChannel('artist', 'hub', { a: 10_000_000, b: 0 });
    for (const w of W) fake.addChannel('hub', w, { a: 10_000_000, b: 0 });
    const ids = Object.fromEntries(W.map((w) => [w, fake.nodeId(w)])) as Record<WorkerId, Hex>;
    const refs: FrameRefs = { k: 0, x: honest.x, y: honest.y, ref_png: toBase64(file(honest.ref)), tile_png: toBase64(file(honest.tile)) };
    const blobs = createFrameBlobs();
    const logs: string[] = [];
    const agent = createPaymentAgent({
      fnn: artist, workerNodes: ids, blobs, refs: { get: async () => refs }, maxFeeShannons: MAX_FEE, pollIntervalMs: 10,
      log: (m) => void logs.push(m),
    });
    open.push({ close: async () => agent.close() });
    const output = createOutput({ job: (id) => h.api.coordinator.info(id) });
    const h = await boot({ output, payments: agent, blobs, workerNodes: ids, refs: { get: async () => refs }, log: (m, e) => void logs.push(`${m} ${String(e ?? '')}`) });

    const job = await h.submit(1);
    const browser = await watch(h, job);
    const w = client(`ws://127.0.0.1:${h.port}/ws/worker`);
    await opened(w);
    w.send({ type: 'hello', worker: 'w1', node_id: ids.w1, token: TOKENS.w1 });
    expect(await w.next()).toEqual({ type: 'rogue', mode: null });
    const assign = await w.until('assign');
    expect(assign).toMatchObject({ job_id: job, k: 0 });

    // the worker: encrypt with the key that is the preimage of its invoice, upload, announce
    const aad = encodeAad(job, 0, ids.w1);
    const { key, nonce, ct } = await encryptFrame(file(honest.frame), aad);
    const inv = await nodes.w1.new_invoice({ amount: PRICE, currency: 'Fibt', payment_preimage: key, hash_algorithm: 'sha256', description: invoiceDescription(job, 0) });
    expect((await fetch(`${h.base}/api/frames/${job}/0`, { method: 'PUT', headers: h.bearer('w1'), body: ct as Uint8Array<ArrayBuffer> })).status).toBe(204);
    w.send({ type: 'frame_ready', job_id: job, k: 0, nonce, aad, invoice: inv.invoice_address });

    const seen: string[] = [];
    const enc = await browser.until('frame_encrypted');
    seen.push(JSON.stringify(enc));
    expect(enc).toMatchObject({ k: 0, worker: 'w1', payment_hash: inv.payment_hash, nonce, aad });
    // the payment is in flight on the node: ciphertext is public, the key and the references are not
    for (let i = 0; i < 500 && !fake.sessions.has(inv.payment_hash); i++) await new Promise((r) => setTimeout(r, 5));
    expect(fake.sessions.has(inv.payment_hash)).toBe(true);
    const ctBack = new Uint8Array(await (await fetch(`${h.base}/api/frames/${job}/0?h=${inv.payment_hash}`)).arrayBuffer());
    expect(bytesToHex(ctBack)).toBe(bytesToHex(ct));
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/0?h=${inv.payment_hash}`)).status).toBe(404);
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/0`)).status).toBe(404);
    expect(h.api.coordinator.history(job).map((e) => e.type)).not.toContain('frame_paid');
    expect(seen.join()).not.toContain(key.slice(2));

    fake.settle(inv.payment_hash);
    const paid = await browser.until('frame_paid');
    expect(paid).toMatchObject({ k: 0, preimage: key, fee: 5_000 });
    const verified = await browser.until('frame_verified');
    expect(verified).toMatchObject({ k: 0, verdict: 'PASS' });
    expect((await browser.until('job_state')).status).toBe('done');
    await browser.until('job_done');
    const r = await fetch(`${h.base}/api/jobs/${job}/refs/0?h=${inv.payment_hash}`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(refs);
    expect(await (await fetch(`${h.base}/api/jobs/${job}`)).json()).toMatchObject({ status: 'done', verified: 1, verdicts: [{ k: 0, worker: 'w1', verdict: 'PASS' }] });
    expect(logs.join('\n')).not.toContain(key.slice(2));
    // the decrypted frame of the done job is the single entry of its archive
    const zip = Buffer.from(await (await fetch(`${h.base}/api/jobs/${job}/output.zip`)).arrayBuffer());
    expect(zip.subarray(30, 30 + 14).toString('ascii')).toBe('frame_0001.png');
    expect(zip.subarray(44, 44 + file(honest.frame).length).equals(Buffer.from(file(honest.frame)))).toBe(true);
    expect((await fetch(`${h.base}/api/jobs/${job}/output.mp4`)).status).toBe(503);
  });
});

// ---------------------------------------------------------------- frame_ready edge cases
describe('a frame_ready the shell must not lose or swallow', () => {
  it('a check that throws leaves nothing behind: the frame is assigned again, also to the same worker, and the job ends', async () => {
    const h = await boot();
    h.pay.cfg.throws = 1;
    const { job, w1 } = await assigned(h);
    await put(h, job, 0, 'w1');
    w1.send(readyMsg(job, 0, 'w1', 'inv-T1')); // the node is down: check throws, the engine re-queues
    expect(await w1.until('assign')).toMatchObject({ job_id: job, k: 0 });
    await put(h, job, 0, 'w1');
    w1.send(readyMsg(job, 0, 'w1', 'inv-T2'));
    const ev = await watch(h, job);
    await ev.until('job_done');
    expect(h.api.coordinator.info(job)).toMatchObject({ status: 'done', verified: 1 });
    expect(h.pay.cfg.checks).toBe(2);
  });

  it('a repeat of frame_ready within one assignment is ignored with a log line', async () => {
    const h = await boot();
    h.pay.cfg.hold = new Promise(() => {});
    const { job, w1 } = await assigned(h);
    await put(h, job, 0, 'w1');
    w1.send(readyMsg(job, 0, 'w1', 'inv-D'));
    w1.send(readyMsg(job, 0, 'w1', 'inv-D2'));
    await vi.waitFor(() => expect(h.logs.join('\n')).toContain('repeated frame_ready'));
    expect(h.pay.cfg.checks).toBe(1);
  });

  it('a frame_ready for another worker\'s frame reaches neither the engine nor the blob store', async () => {
    const claims: string[] = [];
    const blobs = createFrameBlobs();
    const spied = { ...blobs, claim: (...a: Parameters<typeof blobs.claim>) => (claims.push(a[2]), blobs.claim(...a)) };
    const h = await boot({ blobs: spied as typeof blobs });
    const job = await h.submit(2);
    const w1 = await worker(h, 'w1');
    const w2 = await worker(h, 'w2');
    const a1 = await w1.until('assign');
    const a2 = await w2.until('assign');
    await put(h, job, a1.k as number, 'w1');
    await put(h, job, a2.k as number, 'w2');
    w2.send(readyMsg(job, a1.k as number, 'w2')); // w1's frame
    w2.send({ ...readyMsg(job, a2.k as number, 'w2'), job_id: 'otherjob' });
    await new Promise((r) => setTimeout(r, 50));
    expect(claims).toEqual([]);
    expect(h.pay.cfg.checks).toBe(0);
    expect(h.api.coordinator.history(job).map((e) => e.type)).toEqual(['job_state', 'frame_assigned', 'frame_assigned']);
  });
});

describe('blobs under pressure and uploads', () => {
  it('blobs in flight survive uploads of another worker; the honest worker is paid and passes', async () => {
    const blobs = createFrameBlobs(100);
    const h = await boot({ blobs });
    h.pay.cfg.read = (a) => blobs.read(a.job_id, a.k, a.payment_hash);
    const job = await h.submit(2);
    const w1 = await worker(h, 'w1');
    const w2 = await worker(h, 'w2');
    const a1 = await w1.until('assign');
    const a2 = await w2.until('assign');
    let release!: () => void;
    h.pay.cfg.hold = new Promise((r) => (release = r));
    expect((await put(h, job, a1.k as number, 'w1', new Uint8Array(60).fill(5))).status).toBe(204);
    w1.send(readyMsg(job, a1.k as number, 'w1', 'inv-P'));
    await vi.waitFor(() => expect(h.pay.cfg.pays).toBe(1)); // bound, payment held: pinned
    // w2 uploads more than what is left: refused, nothing stored, w1's blob untouched
    const r = await put(h, job, a2.k as number, 'w2', new Uint8Array(60));
    expect(r.status).toBe(503);
    expect(blobs.bytes).toBe(60);
    release();
    const ev = await watch(h, job);
    const v = await ev.until('frame_verified');
    expect(v.verdict).toBe('PASS');
    expect(h.api.coordinator.history(job).some((e) => e.type === 'circuit_breaker')).toBe(false);
    // the verdict is in: the space is free again
    expect((await put(h, job, a2.k as number, 'w2', new Uint8Array(60))).status).toBe(204);
  });

  it('a second upload of a worker while one is in flight is 429 and not buffered', async () => {
    const h = await boot();
    const { job, k } = await assigned(h);
    const raw = await new Promise<Socket>((res) => {
      const s = tcp(h.port, '127.0.0.1', () => {
        // a PUT that announces a body and never sends it
        s.write(`PUT /api/frames/${job}/${k} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${TOKENS.w1}\r\nContent-Length: 1000\r\n\r\nabc`);
        res(s);
      });
      s.on('error', () => {});
    });
    await new Promise((r) => setTimeout(r, 50));
    const second = await put(h, job, k, 'w1', new Uint8Array(10));
    expect(second.status).toBe(429);
    raw.destroy();
    await vi.waitFor(async () => expect((await put(h, job, k, 'w1', new Uint8Array(10))).status).toBe(204));
  });
});

describe('pre-hello sockets per remote address', () => {
  it('one address cannot hold the slots: a worker from another address still gets in', async () => {
    const h = await boot();
    const url = `ws://127.0.0.1:${h.port}/ws/worker`;
    const silent = [client(url), client(url)];
    await Promise.all(silent.map(opened));
    const third = new Promise<number>((res) => {
      const ws = new WebSocket(url);
      sockets.push(ws);
      ws.on('unexpected-response', (_r, r) => res(r.statusCode ?? 0));
      ws.on('error', () => {});
    });
    expect(await third).toBe(503);
    // a different address (127.0.0.2 is loopback on Linux)
    const other = client(url, { localAddress: '127.0.0.2' });
    await opened(other);
    other.send({ type: 'hello', worker: 'w2', node_id: NODES.w2, token: TOKENS.w2 });
    expect(await other.next()).toEqual({ type: 'rogue', mode: null });
    // a socket that said hello no longer counts: the first address has room again after one of its sockets is gone
    silent[0]!.ws.close();
    await silent[0]!.closed;
    await vi.waitFor(async () => {
      const c = client(url);
      await opened(c);
      c.ws.close();
    });
  });
});

describe('references of an attempt are served only after its own frame_paid', () => {
  it('ban and re-assignment: the old attempt\'s references, never the new attempt\'s before its payment', async () => {
    let n = 0;
    const h = await boot({ refs: { get: async (_j, k) => ({ ...refsOf(k), x: ++n }) } });
    h.pay.cfg.verdicts = ['SSIM_FAIL'];
    const job = await h.submit(1);
    const first = 'w1';
    const second = 'w2';
    const c1 = await worker(h, 'w1');
    await c1.until('assign');
    await put(h, job, 0, first);
    c1.send(readyMsg(job, 0, first, 'inv-X1'));
    const ev = await watch(h, job);
    await ev.until('circuit_breaker');
    const refs = async (q: string) => fetch(`${h.base}/api/jobs/${job}/refs/0${q}`);
    const body = async (r: Response) => ((await r.json()) as FrameRefs).x;
    const h1 = hashOf('inv-X1');
    expect(await body(await refs(`?h=${h1}`))).toBe(1);
    expect(await body(await refs(''))).toBe(1);
    // the frame goes to the other worker; its payment is held
    let release!: () => void;
    h.pay.cfg.hold = new Promise((r) => (release = r));
    const c2 = await worker(h, 'w2'); // w1 is banned for this job: the frame waits for another worker
    await c2.until('assign');
    await put(h, job, 0, second);
    c2.send(readyMsg(job, 0, second, 'inv-X2'));
    await vi.waitFor(() => expect(h.pay.cfg.pays).toBe(2));
    const h2 = hashOf('inv-X2');
    expect((await refs(`?h=${h2}`)).status).toBe(404);
    expect(await body(await refs(''))).toBe(1); // still the paid attempt's, never the new tile
    expect(await body(await refs(`?h=${h1}`))).toBe(1);
    release();
    await ev.until('job_done');
    expect(await body(await refs(`?h=${h2}`))).toBe(2);
    expect(await body(await refs(''))).toBe(2);
    expect(await body(await refs(`?h=${h1}`))).toBe(1);
    expect((await refs(`?h=0x${'00'.repeat(32)}`)).status).toBe(404);
  });
});

describe('references that are not configured (a failing prepare)', () => {
  it('prepare rejects: nothing is assigned, nothing is paid, the job ends failed', async () => {
    const h = await boot({ references: placeholderReferences });
    const job = await h.submit(1);
    const w1 = await worker(h, 'w1');
    const got: unknown[] = [];
    w1.ws.on('message', (d: RawData) => got.push(JSON.parse(d.toString()).type));
    const ev = await watch(h, job);
    for (;;) if ((await ev.until('job_state')).status === 'failed') break;
    expect(h.pay.cfg.checks + h.pay.cfg.pays).toBe(0);
    expect(got).not.toContain('assign');
    // each failed preparation announced the frame (MAX_REQUEUES attempts), none reached the worker
    expect(h.api.coordinator.history(job).map((e) => e.type)).toEqual(['job_state', ...Array(MAX_REQUEUES).fill('frame_assigned'), 'job_state']);
    w1.ws.close();
    expect(h.logs.join('\n')).toContain('references are not configured');
  });
});

describe('blobs of an ended job', () => {
  const settle = () => new Promise((r) => setTimeout(r, 40));
  /** a store that holds one 60-byte blob only: any pinned leftover blocks the next upload */
  const tight = () => createFrameBlobs(100);
  const nextJobCanUpload = async (h: Harness, w1: Client) => {
    const next = await h.submit(1);
    const a = await w1.until('assign');
    expect(a).toMatchObject({ job_id: next });
    expect((await put(h, next, a.k as number, 'w1', new Uint8Array(60))).status).toBe(204);
  };

  it('frame_ready during a pause, then cancel: nothing stays pinned and the next job can upload', async () => {
    const blobs = tight();
    const h = await boot({ blobs });
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1', new Uint8Array(60));
    await h.post(`/api/jobs/${job}/pause`);
    w1.send(readyMsg(job, k, 'w1', 'inv-C1')); // checked while paused: bound, no payment
    await vi.waitFor(() => expect(h.pay.cfg.checks).toBe(1));
    await settle();
    await h.post(`/api/jobs/${job}/cancel`);
    await nextJobCanUpload(h, w1);
  });

  it('check answers after the cancel: the late bind does not pin', async () => {
    const blobs = tight();
    const h = await boot({ blobs });
    let open!: () => void;
    h.pay.cfg.checkGate = new Promise((r) => (open = r));
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1', new Uint8Array(60));
    w1.send(readyMsg(job, k, 'w1', 'inv-C2'));
    await vi.waitFor(() => expect(h.pay.cfg.checks).toBe(1));
    await h.post(`/api/jobs/${job}/cancel`);
    open();
    await settle();
    expect(h.pay.cfg.pays).toBe(0);
    await nextJobCanUpload(h, w1);
  });

  it('a payment that fails while paused, then cancel: nothing stays pinned', async () => {
    const blobs = tight();
    const h = await boot({ blobs });
    let release!: () => void;
    h.pay.cfg.hold = new Promise((r) => (release = r));
    h.pay.cfg.failPays = 2;
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1', new Uint8Array(60));
    w1.send(readyMsg(job, k, 'w1', 'inv-C3'));
    await vi.waitFor(() => expect(h.pay.cfg.pays).toBe(1));
    await h.post(`/api/jobs/${job}/pause`);
    release(); // the payment fails now; paused, so it is not tried again
    await settle();
    await h.post(`/api/jobs/${job}/cancel`);
    await nextJobCanUpload(h, w1);
  });

  it('after a job ends done nothing of it is pinned, and its blob is still readable until evicted', async () => {
    const blobs = tight();
    const h = await boot({ blobs });
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1', new Uint8Array(60).fill(7));
    w1.send(readyMsg(job, k, 'w1', 'inv-C4'));
    const ev = await watch(h, job);
    await ev.until('job_done');
    expect((await fetch(`${h.base}/api/frames/${job}/${k}`)).status).toBe(200);
    await nextJobCanUpload(h, w1); // evicts the finished job's blob
    expect((await fetch(`${h.base}/api/frames/${job}/${k}`)).status).toBe(404);
  });

  it('a PUT or frame_ready for an ended job is refused', async () => {
    const h = await boot();
    const { job, w1, k } = await assigned(h);
    await h.post(`/api/jobs/${job}/cancel`);
    expect((await put(h, job, k, 'w1')).status).toBe(403);
    w1.send(readyMsg(job, k, 'w1'));
    await settle();
    expect(h.pay.cfg.checks).toBe(0);
  });

  it('a PUT after the job is done is 403 and stores nothing', async () => {
    const blobs = createFrameBlobs();
    const h = await boot({ blobs });
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-E1'));
    await (await watch(h, job)).until('job_done');
    const before = blobs.bytes;
    expect((await put(h, job, k, 'w1', new Uint8Array(50))).status).toBe(403);
    expect(blobs.bytes).toBe(before);
  });
});

describe('assignments start clean', () => {
  it('a new assign of the frame drops the earlier attempt\'s claimed blob', async () => {
    const blobs = createFrameBlobs();
    const h = await boot({ blobs });
    let open!: () => void;
    h.pay.cfg.checkGate = new Promise((r) => (open = r));
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1', new Uint8Array(30));
    w1.send(readyMsg(job, k, 'w1', 'inv-A1'));
    await vi.waitFor(() => expect(h.pay.cfg.checks).toBe(1));
    expect(blobs.bytes).toBe(30); // claimed, pinned
    w1.ws.close(); // the worker drops: the engine takes the frame back (check not answered yet)
    await w1.closed;
    await new Promise((r) => setTimeout(r, 30));
    const again = await worker(h, 'w1');
    await again.until('assign');
    expect(blobs.bytes).toBe(0); // the new assign released it
    open();
  });
});

describe('references: a failed read is not kept', () => {
  it('a passed attempt whose read failed is read again, at most once a second, and the failure is logged once', async () => {
    let calls = 0;
    const h = await boot({ refs: { get: async (_j, k) => (++calls <= 3 ? Promise.reject(new Error('disk')) : refsOf(k)) } });
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-F1'));
    await (await watch(h, job)).until('job_done');
    const url = `${h.base}/api/jobs/${job}/refs/${k}?h=${hashOf('inv-F1')}`;
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(calls).toBe(1); // at frame_paid
    expect((await fetch(url)).status).toBe(500); // the retry fails too
    expect(calls).toBe(2);
    expect((await fetch(url)).status).toBe(404); // within the second: no call
    expect(calls).toBe(2);
    vi.setSystemTime(Date.now() + 1001);
    expect((await fetch(url)).status).toBe(500);
    expect(calls).toBe(3);
    vi.setSystemTime(Date.now() + 1001);
    expect((await fetch(url)).status).toBe(200);
    expect((await fetch(url)).status).toBe(200);
    expect(calls).toBe(4); // kept now
    expect(h.logs.filter((l) => l.includes('references of job')).length).toBe(1);
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/${k}?h=0x${'01'.repeat(32)}`)).status).toBe(404);
  });

  it('a banned attempt whose read failed is never read again (the frame may carry a new tile)', async () => {
    let calls = 0;
    const h = await boot({ refs: { get: async (_j, k) => (++calls === 1 ? Promise.reject(new Error('disk')) : refsOf(k)) } });
    h.pay.cfg.verdicts = ['SSIM_FAIL'];
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-F2'));
    await (await watch(h, job)).until('circuit_breaker');
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/${k}?h=${hashOf('inv-F2')}`)).status).toBe(404);
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/${k}`)).status).toBe(404);
    expect(calls).toBe(1);
  });

  it('read fails at frame_paid, verify throws, the frame is re-assigned with a new tile: the new tile never leaves before its payment', async () => {
    let calls = 0;
    const h = await boot({ refs: { get: async (_j, k) => (++calls === 1 ? Promise.reject(new Error('disk')) : { ...refsOf(k), x: calls }) } });
    h.pay.cfg.verifyThrows = 1;
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-V1'));
    await w1.until('assign'); // re-queued after the throw, a new tile is prepared for it
    let release!: () => void;
    h.pay.cfg.hold = new Promise((r) => (release = r));
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-V2'));
    await vi.waitFor(() => expect(h.pay.cfg.pays).toBe(2));
    const url = (q: string) => `${h.base}/api/jobs/${job}/refs/${k}${q}`;
    expect((await fetch(url(`?h=${hashOf('inv-V1')}`))).status).toBe(404);
    expect((await fetch(url(''))).status).toBe(404);
    expect((await fetch(url(`?h=${hashOf('inv-V2')}`))).status).toBe(404);
    expect(calls).toBe(1); // no read was tried for an attempt without verdict
    release();
    await (await watch(h, job)).until('job_done');
    expect(((await (await fetch(url(`?h=${hashOf('inv-V2')}`))).json()) as FrameRefs).x).toBe(2);
    expect((await fetch(url(`?h=${hashOf('inv-V1')}`))).status).toBe(404);
  });
});

describe('the shell and the real references module', () => {
  it('a preparation that started earlier and finished after a PASS does not change the tile a repeated read returns', async () => {
    const specs = new Map<string, RefsJob>();
    let refRenders = 0;
    let gate!: () => void;
    const slowFirst = new Promise<void>((r) => (gate = r));
    const noise = (w: number, h: number) => encodePng({ width: w, height: h, data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 7919) % 251)) });
    let draws = 0;
    const refs = createReferences({
      jobs: (id) => specs.get(id),
      randomInt: () => 10 * Math.ceil(++draws / 2), // x and y of the 1st choice are 10, of the 2nd 20
      renderer: {
        async render(r) {
          if (r.denoise && ++refRenders === 1) await slowFirst;
          return noise(r.border ? 64 : r.width, r.border ? 64 : r.height);
        },
      },
    });
    let reads = 0;
    const h = await boot({
      references: refs,
      refs: { get: async (j, k) => (++reads === 1 ? Promise.reject(new Error('disk')) : refs.get(j, k)) },
      jobCreated: (id, spec) => specs.set(id, spec),
    });
    h.pay.cfg.verdict = 'PASS';
    const job = await h.submit(1);
    const w1 = await worker(h, 'w1'); // its preparation (the first reference render) hangs
    await vi.waitFor(() => expect(refRenders).toBe(1));
    w1.ws.close();
    await w1.closed;
    const w2 = await worker(h, 'w2');
    const a = await w2.until('assign');
    await put(h, job, a.k as number, 'w2');
    w2.send(readyMsg(job, a.k as number, 'w2', 'inv-S1'));
    await (await watch(h, job)).until('job_done');
    gate(); // the first preparation finishes now, after the PASS, and chooses its tile later
    await vi.waitFor(() => expect(draws).toBe(4));
    await new Promise((r) => setTimeout(r, 50));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 1001);
    const r = await fetch(`${h.base}/api/jobs/${job}/refs/0?h=${hashOf('inv-S1')}`);
    expect(r.status).toBe(200);
    expect(((await r.json()) as FrameRefs).x).toBe(10); // the paid attempt's tile, not the late one's (20)
  });

  it('the ended job\'s references are dropped after the keep time, in the shell and in the module', async () => {
    const forgotten: string[] = [];
    const ended: string[] = [];
    const h = await boot({ refsKeepMs: 50, jobEnded: (id) => ended.push(id), jobForgotten: (id) => forgotten.push(id), refs: { get: async (_j, k) => (forgotten.length ? Promise.reject(new Error('forgotten')) : refsOf(k)) } });
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-K1'));
    await (await watch(h, job)).until('job_done');
    const url = `${h.base}/api/jobs/${job}/refs/${k}?h=${hashOf('inv-K1')}`;
    expect(ended).toEqual([job]); // the job's renders are told to stop at its end ...
    expect((await fetch(url)).status).toBe(200); // ... what was paid stays readable
    await vi.waitFor(() => expect(forgotten).toEqual([job]));
    expect((await fetch(url)).status).toBe(404); // the usual not-found answer, no error and no log
    expect(h.logs.join('\n')).not.toContain('references of job');
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/${k}`)).status).toBe(404);
  });
});

describe('the retry limit of the references read uses the injected clock', () => {
  it('a failed snapshot is read again only after a second of the server clock; the real clock does not matter', async () => {
    let now = 1_000_000;
    let calls = 0;
    const h = await boot({ clock: { now: () => now }, refs: { get: async (_j, k) => (++calls <= 2 ? Promise.reject(new Error('disk')) : refsOf(k)) } });
    const { job, w1, k } = await assigned(h);
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-C1'));
    await (await watch(h, job)).until('job_done');
    const url = `${h.base}/api/jobs/${job}/refs/${k}?h=${hashOf('inv-C1')}`;
    expect(calls).toBe(1); // the snapshot at frame_paid failed
    expect((await fetch(url)).status).toBe(500); // first retry, also fails
    expect(calls).toBe(2);
    expect((await fetch(url)).status).toBe(404); // same server second: no call
    expect(calls).toBe(2);
    now += 1001;
    expect((await fetch(url)).status).toBe(200);
    expect(calls).toBe(3);
  });
});

describe('jobEnded', () => {
  it('is called when a job is cancelled, and for a queued job cancelled before it ran', async () => {
    const ended: string[] = [];
    const h = await boot({ jobEnded: (id) => ended.push(id) });
    const a = await h.submit(1);
    const b = await h.submit(1); // queued behind a
    await h.post(`/api/jobs/${b}/cancel`);
    await h.post(`/api/jobs/${a}/cancel`);
    expect(ended).toEqual([b, a]);
  });
});

describe('POST /api/jobs/:id/anchor of a cancelled job', () => {
  it('409 while a frame of it is still being paid, 200 after the settlement, and the receipt holds that frame', async () => {
    const fake = createFakeL1();
    const clock = createFakeClock();
    const dir = mkdtempSync(join(tmpdir(), 'fm-settle-'));
    const anchors = createAnchorQueue({ l1: fake.l1, stateFile: join(dir, 's.json'), pollIntervalMs: 1000, pollLimitMs: 10_000, sleep: clock.sleep, now: clock.now });
    const h = await boot({ anchors });
    const { job, w1, k } = await assigned(h);
    let release!: () => void;
    h.pay.cfg.hold = new Promise((r) => (release = r));
    await put(h, job, k, 'w1');
    w1.send(readyMsg(job, k, 'w1', 'inv-S'));
    const ev = await watch(h, job);
    const hash = (await ev.until('frame_encrypted')).payment_hash as Hex;
    expect((await h.post(`/api/jobs/${job}/cancel`)).status).toBe(200);
    const early = await h.post(`/api/jobs/${job}/anchor`);
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'job is still settling frames' });
    expect(fake.sent).toHaveLength(0);
    release();
    await ev.until('frame_verified');
    await vi.waitFor(async () => expect((await h.post(`/api/jobs/${job}/anchor`)).status).toBe(200));
    await vi.waitFor(async () => expect(anchors.status(job)?.status).toBe('committed'));
    const cell = parseReputation((await fake.l1.findReputationUnderLock())[0]!.data);
    expect(cell.receipt).toEqual({ job_id: job, verified: 1, failed: 0, cb_trips: 0, merkle_root: await merkleRoot([hash]) });
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('a job that fails while one payment is still in flight', () => {
  it('the in-flight frame still gets frame_paid and frame_verified; its references and verdict stay readable; nothing stays busy', async () => {
    const h = await boot();
    const job = await h.submit(2);
    const w1 = await worker(h, 'w1');
    const w2 = await worker(h, 'w2');
    const a1 = await w1.until('assign');
    const ev = await watch(h, job);
    // w1's payment hangs on the node
    let release!: () => void;
    h.pay.cfg.hold = new Promise((r) => (release = r));
    await put(h, job, a1.k as number, 'w1');
    w1.send(readyMsg(job, a1.k as number, 'w1', 'inv-F0'));
    await vi.waitFor(() => expect(h.pay.cfg.pays).toBe(1));
    // the other frame fails its payment twice per attempt, MAX_REQUEUES attempts: the job fails
    h.pay.cfg.hold = undefined;
    h.pay.cfg.failPays = 2 * MAX_REQUEUES;
    for (let i = 0; i < MAX_REQUEUES; i++) {
      const a2 = await w2.until('assign');
      expect(a2.k).not.toBe(a1.k);
      await put(h, job, a2.k as number, 'w2');
      w2.send(readyMsg(job, a2.k as number, 'w2', `inv-F${i + 1}`));
    }
    for (;;) if ((await ev.until('job_state')).status === 'failed') break;
    expect((await (await fetch(`${h.base}/api/jobs/${job}`)).json()) as { status: string }).toMatchObject({ status: 'failed' });
    const early = h.api.coordinator.history(job).map((e) => e.type);
    expect(early).not.toContain('frame_paid'); // the payment is still in flight
    expect(h.api.coordinator.settling(job)).toBe(true);
    release();
    expect(await ev.until('frame_paid')).toMatchObject({ k: a1.k });
    expect(await ev.until('frame_verified')).toMatchObject({ k: a1.k, verdict: 'PASS' });
    // what a browser reads afterwards
    const refs = await fetch(`${h.base}/api/jobs/${job}/refs/${a1.k}?h=${hashOf('inv-F0')}`);
    expect(refs.status).toBe(200);
    expect(await refs.json()).toEqual(refsOf(a1.k as number));
    expect((await fetch(`${h.base}/api/jobs/${job}/refs/${a1.k}`)).status).toBe(200);
    expect(await (await fetch(`${h.base}/api/jobs/${job}`)).json()).toMatchObject({ status: 'failed', verified: 1, verdicts: [{ k: a1.k, worker: 'w1', verdict: 'PASS' }] });
    await vi.waitFor(() => expect(h.api.coordinator.settling(job)).toBe(false));
    // nothing is left busy: a new job starts and both workers can take its frames
    const next = await h.submit(2);
    expect(await w1.until('assign')).toMatchObject({ job_id: next });
    expect(await w2.until('assign')).toMatchObject({ job_id: next });
  });
});

describe('create + cancel spam next to an honest job (real references, fake renderer)', () => {
  it('the honest job is done with every frame verified; cancelled jobs end cancelled and none of their renders keeps running', async () => {
    const specs = new Map<string, RefsJob>();
    const noise = (w: number, h: number) => encodePng({ width: w, height: h, data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 7919) % 251)) });
    const spam = new Set<string>();
    let spamPhase = true; // every job created before the honest one is spam
    /** call log of the fake renderer: whose render, and whether it has ended */
    const calls: { job: string; ended: boolean; aborted: boolean }[] = [];
    const jobOf = (seed: number) => [...specs].find(([, s]) => seed >= s.seed && seed < s.seed + 2)![0];
    const refs = createReferences({
      jobs: (id) => specs.get(id),
      renderer: {
        render(r, signal) {
          const call = { job: jobOf(r.seed), ended: false, aborted: false };
          calls.push(call);
          if (!spam.has(call.job)) return Promise.resolve(noise(r.border ? 64 : r.width, r.border ? 64 : r.height));
          // a spam job's render runs until its job is cancelled
          return new Promise<Uint8Array>((_, reject) => {
            const end = () => ((call.ended = call.aborted = true), reject(new Error('render cancelled')));
            if (signal?.aborted) return end();
            signal?.addEventListener('abort', end, { once: true });
          });
        },
      },
    });
    const h = await boot({ references: refs, refs, jobCreated: (id, spec) => (specs.set(id, spec), spamPhase && spam.add(id)), jobEnded: (id) => refs.abort(id) });
    const w1 = await worker(h, 'w1');
    const w2 = await worker(h, 'w2');
    const created: string[] = [];
    for (let i = 0; i < 5; i++) created.push(await h.submit(2)); // the first one is live at once and its render hangs
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    for (let i = 0; i < 5; i++) created.push(await h.submit(2));
    spamPhase = false;
    const honest = await h.submit(2); // behind ten jobs
    const ev = await watch(h, honest);
    const all = await Promise.all(created.map((id) => h.post(`/api/jobs/${id}/cancel`)));
    expect(all.map((r) => r.status)).toEqual(created.map(() => 200));
    // the honest job goes live; each worker takes a frame
    for (const w of [w1, w2]) {
      const a = await w.until('assign');
      expect(a.job_id).toBe(honest);
      const id = w === w1 ? 'w1' : 'w2';
      await put(h, honest, a.k as number, id);
      w.send(readyMsg(honest, a.k as number, id, `inv-H${a.k}`));
    }
    await ev.until('job_done');
    expect(await (await fetch(`${h.base}/api/jobs/${honest}`)).json()).toMatchObject({ status: 'done', verified: 2 });
    for (const id of created) expect(await (await fetch(`${h.base}/api/jobs/${id}`)).json()).toMatchObject({ status: 'cancelled' });
    // the log: spam renders were started, every one of them was stopped by the abort; the honest job's own renders all ran
    const spamCalls = calls.filter((c) => spam.has(c.job));
    expect(spamCalls.length).toBeGreaterThan(0);
    expect(spamCalls.every((c) => c.ended && c.aborted)).toBe(true);
    expect(calls.filter((c) => c.job === honest)).toHaveLength(4); // reference and tile of each of the two frames
  });
});
