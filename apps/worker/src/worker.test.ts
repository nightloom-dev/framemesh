import { createServer } from 'node:http';
import type { IncomingHttpHeaders, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { decodePng, decryptFrame, encodeAad, hexToBytes, invoiceDescription, isWorkerMessage, sha256 } from '@framemesh/protocol';
import type { WorkerMessage } from '@framemesh/protocol';
import { FnnRpcError, FnnTimeoutError, paidPreimage } from '@framemesh/fnn';
import type { Fnn } from '@framemesh/fnn';
import { FakeFnn } from '@framemesh/fnn/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRenderer } from './renderer.ts';
import type { Renderer } from './renderer.ts';
import { createWorker } from './worker.ts';
import type { Worker } from './worker.ts';

class FakeSocket extends EventTarget {
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: WorkerMessage[] = [];
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.serverClose(); }
  open(): void { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  receive(msg: unknown): void { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) })); }
  serverClose(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

interface Upload { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer }

const TOKEN = 'tok-fake-w1';
const assign = (k = 0, job_id = 'job_1') => ({
  type: 'assign', job_id, k, seed_k: 7, spp: 16, res: { width: 32, height: 18 }, scene: 'neon-fiber-crystal',
});
const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

let server: Server;
let base: string;
let uploads: Upload[];
let uploadMode: 'ok' | 'fail' | 'hang';
let net: FakeFnn;
let node: Fnn;
let artist: Fnn;
let worker: Worker;
let logs: string[];
let renderer: Renderer;
let nodeOverride: Partial<Fnn>;
let sock: FakeSocket;

function make(opts: { backoff?: { initial: number; max: number }; fetch?: typeof fetch } = {}): void {
  worker = createWorker({
    worker: 'w1', token: TOKEN, coordinatorUrl: base,
    fnn: new Proxy(node, { get: (t, p) => (nodeOverride as Record<string | symbol, unknown>)[p] ?? (t as never as Record<string | symbol, () => unknown>)[p]?.bind(t) }),
    renderer, price: 1000,
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    log: (l) => logs.push(l), ...opts,
  });
  worker.start();
  sock = FakeSocket.instances.at(-1)!;
}
async function connect(): Promise<void> {
  sock.open();
  await vi.waitFor(() => expect(sock.sent).toHaveLength(1));
  sock.sent.length = 0;
}
const waitSent = (n: number) => vi.waitFor(() => expect(sock.sent).toHaveLength(n));

beforeEach(async () => {
  FakeSocket.instances = [];
  uploads = [];
  logs = [];
  uploadMode = 'ok';
  nodeOverride = {};
  renderer = fakeRenderer;
  net = new FakeFnn();
  node = net.addNode('w1');
  artist = net.addNode('artist');
  net.addChannel('artist', 'w1', { a: 1_000_000_000, b: 0 });
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      uploads.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
      if (uploadMode === 'hang') return;
      res.statusCode = uploadMode === 'ok' ? 204 : 500;
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterEach(async () => {
  worker?.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

describe('worker', () => {
  it('sends hello with the node id on open', async () => {
    make();
    expect(sock.url).toBe(base.replace('http', 'ws').replace(/\/$/, '') + '/ws/worker');
    sock.open();
    await waitSent(1);
    expect(sock.sent[0]).toEqual({ type: 'hello', worker: 'w1', node_id: net.nodeId('w1'), token: TOKEN });
  });

  it('assign: blob decrypts with the invoice preimage to the rendered PNG; aad, description and request are per contract', async () => {
    const png = await fakeRenderer.render(assign() as never, new AbortController().signal);
    renderer = { render: async () => png };
    make();
    await connect();
    sock.receive(assign(3, 'job_9'));
    await waitSent(1);
    const msg = sock.sent[0]!;
    if (msg.type !== 'frame_ready') throw new Error(JSON.stringify(msg));
    const aad = encodeAad('job_9', 3, net.nodeId('w1'));
    expect(msg).toMatchObject({ job_id: 'job_9', k: 3, aad });
    expect(msg.nonce).toMatch(/^0x[0-9a-f]{24}$/);

    // the artist pays the invoice and learns the key
    const inv = await artist.parse_invoice(msg.invoice);
    expect(inv).toMatchObject({ amount: 1000, currency: 'Fibt', hash_algorithm: 'sha256', description: invoiceDescription('job_9', 3) });
    const pay = await artist.send_payment({ invoice: msg.invoice, max_fee_amount: 1_000_000 });
    net.settle(pay.payment_hash);
    const preimage = paidPreimage(await artist.get_payment(pay.payment_hash));
    expect(await sha256(hexToBytes(preimage))).toBe(inv.payment_hash);

    expect(uploads).toHaveLength(1);
    const up = uploads[0]!;
    expect(up.method).toBe('PUT');
    expect(up.url).toBe('/api/frames/job_9/3');
    expect(up.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(up.headers['content-type']).toBe('application/octet-stream');
    expect(up.body.length).toBe(png.length + 16);
    const plain = await decryptFrame(new Uint8Array(up.body), preimage, msg.nonce, aad);
    expect(Buffer.from(plain!)).toEqual(Buffer.from(png));
    expect((await decodePng(plain!)).width).toBe(32);
  });

  it('uploads and gets the answer before frame_ready; invoice exists before frame_ready', async () => {
    const order: string[] = [];
    nodeOverride = { new_invoice: async (r) => (order.push('invoice'), node.new_invoice(r)) };
    const orig = server.listeners('request')[0] as (...a: unknown[]) => void;
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      order.push('upload');
      orig(req, res);
    });
    make();
    await connect();
    const send = sock.send.bind(sock);
    sock.send = (d: string) => (order.push(`ws:${JSON.parse(d).type}`), send(d));
    sock.receive(assign());
    await waitSent(1);
    expect(order).toEqual(['invoice', 'upload', 'ws:frame_ready']);
  });

  it('every attempt of a frame gets a fresh preimage and nonce', async () => {
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    sock.receive(assign());
    await waitSent(2);
    const [a, b] = sock.sent as Extract<WorkerMessage, { type: 'frame_ready' }>[];
    expect(a!.nonce).not.toBe(b!.nonce);
    expect(a!.invoice).not.toBe(b!.invoice);
  });

  it('frame_ready carries render_ms and encrypt_ms from the clock around the render and the encryption', async () => {
    let now = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const png = await fakeRenderer.render(assign() as never, new AbortController().signal);
    renderer = { render: async () => ((now += 2100), png) };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    const m = sock.sent[0] as Extract<WorkerMessage, { type: 'frame_ready' }>;
    expect(m.render_ms).toBe(2100); // from the start of production to its end, nothing else
    expect(m.encrypt_ms).toBe(1); // the clock did not move during the encryption: the floor
    expect(isWorkerMessage(m)).toBe(true);
  });

  it('a clock that does not move still reports exactly 1 ms for both: 0 would mean "not reported"', async () => {
    vi.spyOn(performance, 'now').mockImplementation(() => 5000);
    const png = await fakeRenderer.render(assign() as never, new AbortController().signal);
    renderer = { render: async () => png };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    const m = sock.sent[0] as Extract<WorkerMessage, { type: 'frame_ready' }>;
    expect([m.render_ms, m.encrypt_ms]).toEqual([1, 1]);
  });

  it('price from assign wins over the configuration', async () => {
    make();
    await connect();
    sock.receive({ ...assign(), price: 777 });
    await waitSent(1);
    const m = sock.sent[0] as Extract<WorkerMessage, { type: 'frame_ready' }>;
    expect((await artist.parse_invoice(m.invoice)).amount).toBe(777);
  });

  it('upload failure: one frame_error, no frame_ready', async () => {
    uploadMode = 'fail';
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    await worker.whenIdle();
    expect(sock.sent).toEqual([{ type: 'frame_error', job_id: 'job_1', k: 0, error: expect.stringContaining('500') }]);
  });

  it('invoice failure: one frame_error, no upload, no frame_ready', async () => {
    nodeOverride = { new_invoice: async () => { throw new Error('node down'); } };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    await worker.whenIdle();
    expect(sock.sent).toEqual([{ type: 'frame_error', job_id: 'job_1', k: 0, error: 'invoice failed: Error' }]);
    expect(logs.join('\n')).not.toContain('node down');
    expect(uploads).toHaveLength(0);
  });

  it('render failure becomes frame_error', async () => {
    renderer = { render: async () => { throw new Error('blender crashed'); } };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    expect(sock.sent[0]).toMatchObject({ type: 'frame_error', error: 'blender crashed' });
  });

  it('cancel during render: aborts the renderer, sends nothing, creates no invoice', async () => {
    let signal!: AbortSignal;
    let release!: (b: Uint8Array) => void;
    renderer = { render: (_r, s) => ((signal = s), new Promise((res) => (release = res))) };
    const spy = vi.fn(node.new_invoice.bind(node));
    nodeOverride = { new_invoice: spy };
    make();
    await connect();
    sock.receive(assign());
    await vi.waitFor(() => expect(signal).toBeDefined());
    sock.receive({ type: 'cancel', job_id: 'job_1' });
    expect(signal.aborted).toBe(true);
    release(await fakeRenderer.render(assign() as never, new AbortController().signal));
    await worker.whenIdle();
    await flush();
    expect(sock.sent).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    expect(uploads).toHaveLength(0);
  });

  it('cancel during invoice creation: no upload, nothing sent', async () => {
    let release!: () => void;
    const started = new Promise<void>((started) => {
      nodeOverride = {
        new_invoice: async (r) => { started(); await new Promise<void>((x) => (release = x)); return node.new_invoice(r); },
      };
    });
    make();
    await connect();
    sock.receive(assign());
    await started;
    sock.receive({ type: 'cancel', job_id: 'job_1' });
    release();
    await worker.whenIdle();
    expect(uploads).toHaveLength(0);
    expect(sock.sent).toEqual([]);
  });

  it('cancel during upload: nothing sent, a new frame can start', async () => {
    uploadMode = 'hang';
    make();
    await connect();
    sock.receive(assign());
    await vi.waitFor(() => expect(uploads).toHaveLength(1));
    sock.receive({ type: 'cancel', job_id: 'job_1' });
    await worker.whenIdle();
    expect(sock.sent).toEqual([]);
    uploadMode = 'ok';
    sock.receive(assign(1));
    await waitSent(1);
    expect(sock.sent[0]).toMatchObject({ type: 'frame_ready', k: 1 });
  });

  it('cancel for another job does not touch the frame in progress', async () => {
    make();
    await connect();
    sock.receive(assign());
    sock.receive({ type: 'cancel', job_id: 'other' });
    await waitSent(1);
    expect(sock.sent[0]!.type).toBe('frame_ready');
  });

  it('a second assign while busy gets frame_error and the current frame finishes', async () => {
    let release!: (b: Uint8Array) => void;
    renderer = { render: () => new Promise((res) => (release = res)) };
    make();
    await connect();
    sock.receive(assign(0));
    await vi.waitFor(() => expect(release).toBeDefined());
    sock.receive(assign(1));
    expect(sock.sent).toEqual([{ type: 'frame_error', job_id: 'job_1', k: 1, error: expect.stringContaining('busy') }]);
    release(await fakeRenderer.render(assign() as never, new AbortController().signal));
    await waitSent(2);
    expect(sock.sent[1]).toMatchObject({ type: 'frame_ready', k: 0 });
  });

  it('rogue modes: garbage is not the rendered image; wrong_key does not decrypt with the preimage', async () => {
    make();
    await connect();
    sock.receive({ type: 'rogue', mode: 'wrong_key' });
    sock.receive(assign());
    await waitSent(1);
    const m = sock.sent[0] as Extract<WorkerMessage, { type: 'frame_ready' }>;
    const pay = await artist.send_payment({ invoice: m.invoice, max_fee_amount: 1_000_000 });
    net.settle(pay.payment_hash);
    const preimage = paidPreimage(await artist.get_payment(pay.payment_hash));
    expect(await decryptFrame(new Uint8Array(uploads[0]!.body), preimage, m.nonce, m.aad)).toBeNull();

    sock.receive({ type: 'rogue', mode: null });
    sock.receive(assign(1));
    await waitSent(2);
    const h = sock.sent[1] as Extract<WorkerMessage, { type: 'frame_ready' }>;
    const pay2 = await artist.send_payment({ invoice: h.invoice, max_fee_amount: 1_000_000 });
    net.settle(pay2.payment_hash);
    const p2 = paidPreimage(await artist.get_payment(pay2.payment_hash));
    expect(await decryptFrame(new Uint8Array(uploads[1]!.body), p2, h.nonce, h.aad)).not.toBeNull();
  });

  describe('rogue mode switching through the socket loop', () => {
    /** The artist pays frame `i`'s invoice, learns the key and returns the decrypted upload (null: key does not open it). */
    async function opened(i: number): Promise<Uint8Array | null> {
      const m = sock.sent[i] as Extract<WorkerMessage, { type: 'frame_ready' }>;
      expect(m.type).toBe('frame_ready');
      const pay = await artist.send_payment({ invoice: m.invoice, max_fee_amount: 1_000_000 });
      net.settle(pay.payment_hash);
      const preimage = paidPreimage(await artist.get_payment(pay.payment_hash));
      return decryptFrame(new Uint8Array(uploads[i]!.body), preimage, m.nonce, m.aad);
    }
    const honestPng = () => fakeRenderer.render(assign() as never, new AbortController().signal);

    it('honest, rogue on, the next frame is the attack, rogue off, honest again', async () => {
      const seen: { res: { width: number; height: number }; spp: number }[] = [];
      renderer = { render: (r, s) => (seen.push({ res: r.res, spp: r.spp }), fakeRenderer.render(r, s)) };
      make();
      await connect();
      const honest = Buffer.from(await honestPng());
      sock.receive(assign(0));
      await waitSent(1);
      expect(Buffer.from((await opened(0))!)).toEqual(honest);

      sock.receive({ type: 'rogue', mode: 'garbage' });
      sock.receive(assign(1));
      await waitSent(2);
      const noise = (await opened(1))!;
      expect(Buffer.from(noise)).not.toEqual(honest);
      expect([(await decodePng(noise)).width, (await decodePng(noise)).height]).toEqual([32, 18]);

      sock.receive({ type: 'rogue', mode: 'upscale' });
      sock.receive(assign(2));
      await waitSent(3);
      expect(seen[1]).toEqual({ res: { width: 11, height: 6 }, spp: 4 }); // 1/3 of 32x18, 4 spp (garbage rendered nothing)
      expect((await decodePng((await opened(2))!)).width).toBe(32);

      sock.receive({ type: 'rogue', mode: 'wrong_key' });
      sock.receive(assign(3));
      await waitSent(4);
      expect(await opened(3)).toBeNull();

      sock.receive({ type: 'rogue', mode: null });
      sock.receive(assign(4));
      await waitSent(5);
      expect(Buffer.from((await opened(4))!)).toEqual(honest);
    });

    it('a rogue message in the middle of a render does not change that frame; the next one follows the new mode', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let first = true;
      renderer = { render: async (r, s) => { if (first) { first = false; await gate; } return fakeRenderer.render(r, s); } };
      make();
      await connect();
      const honest = Buffer.from(await honestPng());
      sock.receive(assign(0)); // honest when it starts
      await vi.waitFor(() => expect(first).toBe(false));
      sock.receive({ type: 'rogue', mode: 'wrong_key' }); // arrives mid-render
      release();
      await waitSent(1);
      expect(Buffer.from((await opened(0))!)).toEqual(honest); // still honest
      sock.receive(assign(1));
      await waitSent(2);
      expect(await opened(1)).toBeNull(); // from the next frame on
    });

    it('stop() resets the mode: a restarted worker renders honestly', async () => {
      make();
      await connect();
      sock.receive({ type: 'rogue', mode: 'wrong_key' });
      worker.stop();
      worker.start();
      sock = FakeSocket.instances.at(-1)!;
      await connect();
      sock.receive(assign());
      await waitSent(1);
      expect(await opened(0)).not.toBeNull();
    });
  });

  it('a node error that echoes the key in base64 or as bytes never reaches frame_error or the log', async () => {
    const seen: string[] = [];
    nodeOverride = {
      new_invoice: async (r) => {
        const raw = Buffer.from(r.payment_preimage!.slice(2), 'hex');
        seen.push(raw.toString('base64'), raw.toString('base64url'), [...raw].join(','));
        throw Object.assign(new Error(`rejected ${seen.join(' | ')}`), { code: -32602 });
      },
    };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    expect(sock.sent[0]).toEqual({ type: 'frame_error', job_id: 'job_1', k: 0, error: 'invoice failed: -32602' });
    const all = [...logs, JSON.stringify(sock.sent)].join('\n');
    for (const v of seen) expect(all).not.toContain(v);
    expect(logs.join('\n')).toContain('invoice failed: -32602');
  });

  it('a string error code is not echoed: only numeric codes and known error names reach frame_error', async () => {
    nodeOverride = { new_invoice: async () => { throw Object.assign(new Error('x'), { code: 'leak-0123456789abcdef', name: 'Whatever-secret' }); } };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    expect(sock.sent[0]).toEqual({ type: 'frame_error', job_id: 'job_1', k: 0, error: 'invoice failed: unknown' });
  });

  it.each([
    ['an unknown name', { type: 'rogue', mode: 'sabotage' }],
    ['a wrong type', { type: 'rogue', mode: 5 }],
    ['a missing field', { type: 'rogue' }],
  ])('a rogue message with %s is logged and ignored: the previous mode stays', async (_n, msg) => {
    make();
    await connect();
    sock.receive({ type: 'rogue', mode: 'wrong_key' });
    sock.receive(msg);
    expect(logs).toContain('ignored a malformed rogue');
    expect(logs.filter((l) => l.startsWith('rogue mode:'))).toEqual(['rogue mode: wrong_key']);
    sock.receive(assign(0));
    await waitSent(1);
    const m = sock.sent[0] as Extract<WorkerMessage, { type: 'frame_ready' }>;
    const pay = await artist.send_payment({ invoice: m.invoice, max_fee_amount: 1_000_000 });
    net.settle(pay.payment_hash);
    const preimage = paidPreimage(await artist.get_payment(pay.payment_hash));
    expect(await decryptFrame(new Uint8Array(uploads[0]!.body), preimage, m.nonce, m.aad)).toBeNull(); // still wrong_key
  });

  it.each([
    ['a name outside the client package list', { name: 'FnnMadeUpError' }, 'unknown'],
    ['a name that only looks like a client error', { name: 'FnnAnythingGoesHereError' }, 'unknown'],
    ['a code above the JSON-RPC range (falls back to the name)', { code: -31999 }, 'Error'],
    ['a code below the JSON-RPC range', { code: -32769 }, 'Error'],
    ['a positive code', { code: 500 }, 'Error'],
    ['a fractional code', { code: -32000.5 }, 'Error'],
  ])('a node error with %s is not echoed as given', async (_n, props, label) => {
    nodeOverride = { new_invoice: async () => { throw Object.assign(new Error('x'), props); } };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    expect(sock.sent[0]).toEqual({ type: 'frame_error', job_id: 'job_1', k: 0, error: `invoice failed: ${label}` });
  });

  it('a new_invoice that throws synchronously with the preimage in its message leaks it nowhere', async () => {
    let pre = '';
    nodeOverride = { new_invoice: ((r: { payment_preimage: string }) => { pre = r.payment_preimage; throw new Error(`dup ${pre}`); }) as never };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    expect(pre).toMatch(/^0x[0-9a-f]{64}$/);
    expect(sock.sent[0]).toMatchObject({ type: 'frame_error', error: 'invoice failed: Error' });
    const all = [...logs, JSON.stringify(sock.sent)].join('\n');
    expect(all).not.toContain(pre);
    expect(all).not.toContain(pre.slice(2));
  });

  it.each([
    ['FnnRpcError (labelled by its code)', new FnnRpcError(-32601, 'x'), '-32601'],
    ['FnnTimeoutError (labelled by its class name)', new FnnTimeoutError('new_invoice', 5), 'FnnTimeoutError'],
    ['a code at the upper bound', Object.assign(new Error('x'), { code: -32000 }), '-32000'],
    ['code 0 (the client fallback)', Object.assign(new Error('x'), { code: 0 }), '0'],
    ['a code at the lower bound', Object.assign(new Error('x'), { code: -32768 }), '-32768'],
  ])('a node error that is %s keeps its label', async (_n, err, label) => {
    nodeOverride = { new_invoice: async () => { throw err; } };
    make();
    await connect();
    sock.receive(assign());
    await waitSent(1);
    expect(sock.sent[0]).toEqual({ type: 'frame_error', job_id: 'job_1', k: 0, error: `invoice failed: ${label}` });
  });

  it.each([
    ['scene outside the contract', { scene: '../../x' }],
    ['non-integer samples', { spp: 1.5 }],
    ['zero samples', { spp: 0 }],
    ['non-integer seed', { seed_k: 1.5 }],
    ['negative seed', { seed_k: -1 }],
    ['seed above 2^31-1', { seed_k: 2 ** 31 }],
    ['resolution above the pixel limit', { res: { width: 1921, height: 1081 } }],
    ['price of the wrong type', { price: '5' }],
    ['price null', { price: null }],
    ['price zero', { price: 0 }],
  ])('refuses an assign with %s: one frame_error, nothing rendered or uploaded', async (_n, bad) => {
    const spy = vi.fn(fakeRenderer.render);
    renderer = { render: spy };
    make();
    await connect();
    sock.receive({ ...assign(), ...bad });
    await waitSent(1);
    expect(sock.sent[0]).toMatchObject({ type: 'frame_error', job_id: 'job_1', k: 0 });
    await flush();
    expect(sock.sent).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
    expect(uploads).toHaveLength(0);
  });

  it('an assign before the node id is known gets frame_error, not an aad with null', async () => {
    nodeOverride = { node_info: () => new Promise(() => {}) };
    make();
    sock.open();
    sock.receive(assign());
    await waitSent(1);
    expect(sock.sent[0]).toMatchObject({ type: 'frame_error', job_id: 'job_1', k: 0 });
    expect(uploads).toHaveLength(0);
  });

  it('broken JSON, an array, a non-object and an unknown type are ignored without a reply', async () => {
    make();
    await connect();
    for (const data of ['{nope', '[1,2]', '42', 'null', JSON.stringify({ type: 'dance' }), JSON.stringify({ type: 'assign', job_id: '../x', k: 0 })]) {
      sock.dispatchEvent(new MessageEvent('message', { data }));
    }
    await flush();
    expect(sock.sent).toEqual([]);
    sock.receive(assign()); // still alive
    await waitSent(1);
    expect(sock.sent[0]!.type).toBe('frame_ready');
  });

  it('cancel arriving between the answer to PUT and frame_ready: nothing is sent', async () => {
    const f = (async () => {
      sock.receive({ type: 'cancel', job_id: 'job_1' });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    make({ fetch: f });
    await connect();
    sock.receive(assign());
    await worker.whenIdle();
    await flush();
    expect(sock.sent).toEqual([]);
  });

  describe('reconnect (fake timers)', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));

    it('the backoff starts over after a successful hello', async () => {
      make({ backoff: { initial: 100, max: 1000 } });
      await vi.advanceTimersByTimeAsync(0);
      sock.serverClose(); // waits 100
      await vi.advanceTimersByTimeAsync(100);
      FakeSocket.instances[1]!.serverClose(); // waits 200
      await vi.advanceTimersByTimeAsync(200);
      sock = FakeSocket.instances[2]!;
      await connect(); // hello sent: the delay is back to 100
      sock.serverClose();
      await vi.advanceTimersByTimeAsync(99);
      expect(FakeSocket.instances).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSocket.instances).toHaveLength(4);
    });

    it('rogue mode is dropped when the socket closes: the next connection renders honestly', async () => {
      make({ backoff: { initial: 100, max: 100 } });
      await vi.advanceTimersByTimeAsync(0);
      await connect();
      sock.receive({ type: 'rogue', mode: 'wrong_key' });
      sock.serverClose();
      await vi.advanceTimersByTimeAsync(100);
      sock = FakeSocket.instances[1]!;
      await connect();
      sock.receive(assign());
      await waitSent(1);
      const m = sock.sent[0] as Extract<WorkerMessage, { type: 'frame_ready' }>;
      const pay = await artist.send_payment({ invoice: m.invoice, max_fee_amount: 1_000_000 });
      net.settle(pay.payment_hash);
      const preimage = paidPreimage(await artist.get_payment(pay.payment_hash));
      expect(await decryptFrame(new Uint8Array(uploads[0]!.body), preimage, m.nonce, m.aad)).not.toBeNull();
    });

    it('reconnects with capped backoff and says hello again', async () => {
      make({ backoff: { initial: 100, max: 250 } });
      await vi.advanceTimersByTimeAsync(0);
      sock.open();
      await vi.waitFor(() => expect(sock.sent).toHaveLength(1));
      sock.serverClose();
      expect(FakeSocket.instances).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(99);
      expect(FakeSocket.instances).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSocket.instances).toHaveLength(2);
      const s2 = FakeSocket.instances[1]!;
      // second drop before open: delay doubled to 200, then capped at 250
      s2.serverClose();
      await vi.advanceTimersByTimeAsync(199);
      expect(FakeSocket.instances).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSocket.instances).toHaveLength(3);
      FakeSocket.instances[2]!.serverClose();
      await vi.advanceTimersByTimeAsync(249);
      expect(FakeSocket.instances).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSocket.instances).toHaveLength(4);
      const s4 = FakeSocket.instances[3]!;
      s4.open();
      await vi.waitFor(() => expect(s4.sent).toHaveLength(1));
      expect(s4.sent[0]).toMatchObject({ type: 'hello', worker: 'w1', token: TOKEN });
    });

    it('a frame in progress when the connection drops is abandoned: no invoice, no upload, nothing sent', async () => {
      let release!: (b: Uint8Array) => void;
      let signal!: AbortSignal;
      renderer = { render: (_r, s) => ((signal = s), new Promise((res) => (release = res))) };
      const spy = vi.fn(node.new_invoice.bind(node));
      nodeOverride = { new_invoice: spy };
      make({ backoff: { initial: 100, max: 100 } });
      await vi.advanceTimersByTimeAsync(0);
      await connect();
      sock.receive(assign());
      await vi.waitFor(() => expect(signal).toBeDefined());
      const first = sock;
      first.serverClose();
      expect(signal.aborted).toBe(true);
      release(await fakeRenderer.render(assign() as never, new AbortController().signal));
      await worker.whenIdle();
      expect(first.sent).toEqual([]);
      expect(spy).not.toHaveBeenCalled();
      expect(uploads).toHaveLength(0);
    });

    it('stop() leaves no timer and no socket', async () => {
      make({ backoff: { initial: 100, max: 100 } });
      await vi.advanceTimersByTimeAsync(0);
      sock.open();
      sock.serverClose(); // arms the reconnect timer
      expect(vi.getTimerCount()).toBe(1);
      worker.stop();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(FakeSocket.instances).toHaveLength(1);

      make();
      sock.open();
      worker.stop();
      expect(sock.readyState).toBe(3);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(100_000);
      expect(FakeSocket.instances).toHaveLength(2);
    });
  });

  describe('frame key never leaks', () => {
    it('is absent from logs, errors and frame_error texts, in a full frame and in failing ones', async () => {
      const keys: string[] = [];
      const real = node.new_invoice.bind(node);
      // A node whose error echoes the request, the worst case for a leak.
      let fail = false;
      nodeOverride = {
        new_invoice: async (r) => {
          keys.push(r.payment_preimage!);
          if (fail) throw new Error(`rejected ${JSON.stringify(r)}`);
          return real(r);
        },
      };
      const out: string[] = [];
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
        vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void out.push(a.join(' '))));
      make();
      await connect();
      sock.receive(assign(0));
      await waitSent(1);
      fail = true;
      sock.receive(assign(1));
      await waitSent(2);
      uploadMode = 'fail';
      fail = false;
      sock.receive(assign(2));
      await waitSent(3);
      spies.forEach((s) => s.mockRestore());

      const seen = [...logs, ...out, JSON.stringify(sock.sent)].join('\n');
      expect(keys).toHaveLength(3);
      expect(sock.sent[1]).toMatchObject({ type: 'frame_error' });
      for (const key of keys) {
        const bare = key.slice(2);
        for (const v of [key, bare, key.toUpperCase(), bare.toUpperCase()]) expect(seen).not.toContain(v);
      }
      // the hex of the preimage is not hidden by case games either
      expect(seen.toLowerCase()).not.toMatch(new RegExp(keys.map((k) => k.slice(2)).join('|')));
    });
  });
});
