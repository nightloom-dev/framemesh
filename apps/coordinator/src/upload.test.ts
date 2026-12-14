import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { request } from 'node:http';
import { connect } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Payments } from './core.ts';
import { createFrameBlobs } from './blobs.ts';
import { createApiServer } from './server.ts';
import type { ApiOptions } from './server.ts';
import { createRateLimiter } from './limits.ts';
import { createUploadStore, MAX_BLEND_BYTES } from './upload.ts';
import type { UploadStore } from './upload.ts';
import { WebSocket } from 'ws';

const BLEND = Buffer.concat([Buffer.from('BLENDER-v405REND'), Buffer.alloc(100, 1)]);
let root: string;
let store: UploadStore;
const open: { close(): Promise<void> }[] = [];
const sockets: WebSocket[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fm-upload-'));
  store = createUploadStore(root);
});
afterEach(async () => {
  vi.useRealTimers();
  for (const s of sockets.splice(0)) s.terminate();
  for (const s of open.splice(0)) await s.close();
  rmSync(root, { recursive: true, force: true });
});

const never = async () => {
  throw new Error('not used');
};
async function boot(o: Partial<ApiOptions> = {}) {
  const api = createApiServer({
    payments: { check: never, pay: never, verify: never } as unknown as Payments,
    references: { prepare: async () => {} },
    refs: { get: never },
    blobs: createFrameBlobs(),
    tokens: { w1: 'w1-token-aaaaaaaaaaaa', w2: 'w2-token-bbbbbbbbbbbb', w3: 'w3-token-cccccccccccc' },
    workerNodes: { w1: `0x02${'a1'.repeat(32)}`, w2: `0x02${'a2'.repeat(32)}`, w3: `0x02${'a3'.repeat(32)}` },
    price: 100_000,
    maxFeeShannons: 6_000,
    uploads: store,
    scenes: store,
    ...o,
  });
  open.push(api);
  const { port } = await api.listen(0, '127.0.0.1');
  const send = (file: Uint8Array | undefined, fields: Record<string, string> = {}, name = 'scene.blend') => {
    const f = new FormData();
    if (file) f.append('blend', new Blob([new Uint8Array(file)]), name);
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    return fetch(`http://127.0.0.1:${port}/api/jobs`, { method: 'POST', body: f });
  };
  return { api, port, send };
}
const stored = () => readdirSync(root);

describe('upload of a .blend', () => {
  it('stores a valid file under the job id and serves it back to GET /scene', async () => {
    const h = await boot();
    const r = await h.send(BLEND, { frames: '2' });
    expect(r.status).toBe(200);
    const { job_id } = (await r.json()) as { job_id: string };
    expect(readFileSync(join(root, job_id, 'scene.blend')).equals(BLEND)).toBe(true);
    expect(stored()).toEqual([job_id]);
    const info = await (await fetch(`http://127.0.0.1:${h.port}/api/jobs/${job_id}`)).json();
    expect(info).toMatchObject({ scene: 'upload', frames: 2 });
    const opened = await store.open(job_id);
    expect(opened?.size).toBe(BLEND.length);
    const got: Buffer[] = [];
    for await (const c of opened!.body) got.push(c as Buffer);
    expect(Buffer.concat(got).equals(BLEND)).toBe(true);
  });

  it('refuses a file over 25 MB with 413 and writes nothing', async () => {
    const h = await boot();
    const big = Buffer.concat([Buffer.from('BLENDER'), Buffer.alloc(MAX_BLEND_BYTES, 1)]);
    expect((await h.send(big)).status).toBe(413);
    expect(stored()).toEqual([]);
  });

  it('refuses what is not a .blend with 400 and writes nothing (also a gzip or zstd of something else)', async () => {
    const h = await boot();
    for (const bad of [Buffer.from('<html>hello</html>'), Buffer.from('BLEND'), gzipSync(Buffer.from('not blender at all')), zstdCompressSync(Buffer.from('not blender at all')), Buffer.from([0x1f, 0x8b, 1, 2, 3])]) {
      expect((await h.send(bad)).status).toBe(400);
    }
    expect((await h.send(undefined)).status).toBe(400);
    expect(stored()).toEqual([]);
  });

  it('accepts the compressed forms Blender writes (gzip, zstd)', async () => {
    const h = await boot();
    for (const ok of [gzipSync(BLEND), zstdCompressSync(BLEND)]) expect((await h.send(ok)).status).toBe(200);
    expect(stored()).toHaveLength(2);
  });

  it('never uses the client file name as a path', async () => {
    const h = await boot();
    const r = await h.send(BLEND, {}, '../../../evil.blend');
    const { job_id } = (await r.json()) as { job_id: string };
    expect(stored()).toEqual([job_id]);
    expect(readdirSync(join(root, job_id))).toEqual(['scene.blend']);
    expect(existsSync(join(root, '..', 'evil.blend'))).toBe(false);
    // and the store itself refuses an id that would leave the directory
    expect(() => store.save('../evil', BLEND)).toThrow();
    expect(() => store.save('a/b', BLEND)).toThrow();
    expect(store.dirOf('../..')).toBeUndefined();
  });

  it('refuses a resolution below 128x64 (the reference width and the tile height) and accepts exactly that', async () => {
    const h = await boot();
    expect((await h.send(BLEND, { width: '127', height: '72' })).status).toBe(400);
    expect((await h.send(BLEND, { width: '128', height: '63' })).status).toBe(400);
    expect((await h.send(BLEND, { width: '128x', height: '64' })).status).toBe(400);
    expect(stored()).toEqual([]);
    expect((await h.send(BLEND, { width: '128', height: '64' })).status).toBe(200);
  });

  it('refuses unknown fields and multipart when no store is configured', async () => {
    const h = await boot();
    expect((await h.send(BLEND, { scene_id: 'x' })).status).toBe(400);
    const plain = await boot({ uploads: undefined });
    expect((await plain.send(BLEND)).status).toBe(415);
  });
});

describe('limits', () => {
  it('answers 429 once the rate limit is used up', async () => {
    let t = 0;
    const h = await boot({ rateLimit: createRateLimiter({ max: 2, windowMs: 60_000, now: () => t }) });
    const post = () => fetch(`http://127.0.0.1:${h.port}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }) });
    expect([(await post()).status, (await post()).status]).toEqual([200, 200]);
    const r = await post();
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('60');
    t = 60_000;
    expect((await post()).status).toBe(200);
  });

  it('keys the limit on the last X-Forwarded-For entry when the proxy is trusted', async () => {
    const h = await boot({ trustProxy: true, rateLimit: createRateLimiter({ max: 1, windowMs: 60_000, now: () => 0 }) });
    const post = (xff: string) => fetch(`http://127.0.0.1:${h.port}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': xff }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }) });
    expect((await post('9.9.9.9, 1.1.1.1')).status).toBe(200);
    expect((await post('8.8.8.8, 1.1.1.1')).status).toBe(429); // the forged first entry does not buy a new budget
    expect((await post('1.1.1.2')).status).toBe(200);
  });

  it('caps the queue (503), the first job runs and the others wait with position and eta_s', async () => {
    const h = await boot({ maxQueuedJobs: 2 });
    const post = () => fetch(`http://127.0.0.1:${h.port}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }) });
    const rs = [];
    for (let i = 0; i < 4; i++) rs.push(post().then(async (r) => ({ status: r.status, body: (await r.json()) as Record<string, unknown> })));
    const out = [];
    for (const r of rs) out.push(await r);
    expect(out.map((o) => o.status)).toEqual([200, 200, 200, 503]);
    expect(out[2]!.body).toMatchObject({ status: 'queued', position: 2 });
    expect(out[2]!.body).toHaveProperty('eta_s');
  });

  it('caps browser sockets per job (32); another job is not affected', async () => {
    const h = await boot();
    const mk = async () => {
      const r = await fetch(`http://127.0.0.1:${h.port}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }) });
      return ((await r.json()) as { job_id: string }).job_id;
    };
    const a = await mk();
    const b = await mk();
    const connect = (id: string) =>
      new Promise<'open' | number>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${h.port}/ws/jobs/${id}`);
        sockets.push(ws);
        ws.on('open', () => resolve('open'));
        ws.on('unexpected-response', (_q, res) => resolve(res.statusCode ?? 0));
        ws.on('error', () => {});
      });
    for (let i = 0; i < 32; i++) expect(await connect(a)).toBe('open');
    expect(await connect(a)).toBe(503);
    expect(await connect(b)).toBe('open');
  });
});

describe('hardening of the upload path', () => {
  const mp = (boundary: string, parts: number) => Buffer.from(Array.from({ length: parts }, (_, i) => `--${boundary}\r\nContent-Disposition: form-data; name="p${i}"\r\n\r\n1\r\n`).join('') + `--${boundary}--\r\n`);
  const raw = (port: number, headers: Record<string, string>, body?: Buffer) =>
    new Promise<{ status: number; retry?: string }>((resolve, reject) => {
      const rq = request({ port, host: '127.0.0.1', method: 'POST', path: '/api/jobs', headers }, (res) => (res.resume(), resolve({ status: res.statusCode ?? 0, retry: res.headers['retry-after'] as string | undefined })));
      rq.on('error', reject);
      if (body) rq.end(body);
    });

  it('refuses a body with thousands of parts before formData() sees it', async () => {
    const h = await boot();
    const spy = vi.spyOn(Request.prototype, 'formData');
    try {
      const body = mp('XB', 5000);
      expect((await raw(h.port, { 'content-type': 'multipart/form-data; boundary=XB', 'content-length': String(body.length) }, body)).status).toBe(400);
      expect(spy).not.toHaveBeenCalled();
      const ok = mp('XB', 3); // a small form gets to the parser (then fails for lack of a file)
      expect((await raw(h.port, { 'content-type': 'multipart/form-data; boundary=XB', 'content-length': String(ok.length) }, ok)).status).toBe(400);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  const hold = (port: number, xff: string) => {
    const rq = request({ port, host: '127.0.0.1', method: 'POST', path: '/api/jobs', headers: { 'content-type': 'multipart/form-data; boundary=XB', 'transfer-encoding': 'chunked', 'x-forwarded-for': xff } });
    rq.on('error', () => {});
    rq.write('--XB\r\n'); // the body never ends
    return rq;
  };
  const tick = () => new Promise((r) => setImmediate(r));
  const settle = async () => {
    for (let i = 0; i < 50; i++) await tick();
  };
  const small = (port: number, xff: string) => {
    const body = mp('XB', 1);
    return raw(port, { 'content-type': 'multipart/form-data; boundary=XB', 'content-length': String(body.length), 'x-forwarded-for': xff }, body);
  };

  it('4 bodies at once in all and 1 per client key; the refused body is not read', async () => {
    const h = await boot({ trustProxy: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const held = [hold(h.port, 'k1')];
    await settle();
    const spy = vi.spyOn(Request.prototype, 'formData');
    try {
      expect(await small(h.port, 'k1')).toEqual({ status: 503, retry: '5' }); // the same key
      expect(spy).not.toHaveBeenCalled();
      for (const k of ['k2', 'k3', 'k4']) held.push(hold(h.port, k)); // another key still gets a slot
      await settle();
      expect((await small(h.port, 'k5')).status).toBe(503); // 4 are in use in all
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      for (const rq of held) rq.destroy();
    }
  });

  it('cuts a body that is not complete after 60 s and gives the slot back', async () => {
    const h = await boot({ trustProxy: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const slow = hold(h.port, 'k1');
    await settle();
    expect((await small(h.port, 'k1')).status).toBe(503);
    vi.advanceTimersByTime(59_999);
    await settle();
    expect((await small(h.port, 'k1')).status).toBe(503);
    vi.advanceTimersByTime(1);
    await settle();
    const closed = await new Promise<boolean>((r) => (slow.on('close', () => r(true)), slow.destroyed && r(true)));
    expect(closed).toBe(true);
    expect((await small(h.port, 'k1')).status).toBe(400); // the slot is free: a body is read again (and has no file)
  });

  it('accepts only one plain boundary in the Content-Type; formData() never sees the other forms', async () => {
    const h = await boot();
    const spy = vi.spyOn(Request.prototype, 'formData');
    try {
      const body = mp('b', 3);
      for (const ct of ['multipart/form-data; xboundary=x; boundary=b', 'multipart/form-data; foo="boundary=x"; boundary=b', 'multipart/form-data; boundary="a\\"b"', 'multipart/form-data; boundary="b', 'multipart/form-data; boundary=""', `multipart/form-data; boundary="${'b'.repeat(71)}"`, 'multipart/form-data; boundary="b"; charset=UTF-8', 'multipart/form-data; charset=UTF-8; boundary="b"', 'multipart/form-data; boundary=b; charset=x']) {
        expect((await raw(h.port, { 'content-type': ct, 'content-length': String(body.length) }, body)).status).toBe(400);
      }
      expect(spy).not.toHaveBeenCalled();
      // a boundary that differs from the body's only in letter case is harmless: no delimiter matches, no file
      const upper = mp('B', 2);
      expect((await raw(h.port, { 'content-type': 'multipart/form-data; boundary=b', 'content-length': String(upper.length) }, upper)).status).toBe(400);
    } finally {
      spy.mockRestore();
    }
  });

  it('accepts a quoted boundary (.NET, PowerShell) and an upper-case media type, with the same boundary for counter and parser', async () => {
    const h = await boot();
    const fd = (b: string) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="blend"; filename="x.blend"\r\n\r\n${BLEND.toString('latin1')}\r\n--${b}--\r\n`, 'latin1');
    for (const ct of ['multipart/form-data; boundary="b-1"', 'Multipart/Form-Data; boundary=b-1']) {
      const body = fd('b-1');
      expect((await raw(h.port, { 'content-type': ct, 'content-length': String(body.length) }, body)).status).toBe(200);
    }
    expect(stored()).toHaveLength(2);
  });

  it('refuses a part whose header block does not end within 1 KiB', async () => {
    const h = await boot();
    const spy = vi.spyOn(Request.prototype, 'formData');
    try {
      const body = Buffer.from(`--b\r\nContent-Disposition: form-data; name="blend"; filename="a.blend"\r\n${'X-Pad: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\r\n'.repeat(100)}\r\nBLENDER\r\n--b--\r\n`);
      expect((await raw(h.port, { 'content-type': 'multipart/form-data; boundary=b', 'content-length': String(body.length) }, body)).status).toBe(400);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('with the queue full a large upload is refused without its body being read', async () => {
    const h = await boot({ maxQueuedJobs: 1 });
    const post = () => fetch(`http://127.0.0.1:${h.port}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }) });
    await post(); // runs
    await post(); // waits: the queue is full
    const spy = vi.spyOn(Request.prototype, 'formData');
    try {
      const big = mp('XB', 1);
      expect((await raw(h.port, { 'content-type': 'multipart/form-data; boundary=XB', 'content-length': String(big.length) }, big)).status).toBe(503);
      expect(spy).not.toHaveBeenCalled();
      expect(stored()).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('stops a chunked body without Content-Length at the cap (413)', async () => {
    const h = await boot();
    // a raw socket: the answer is read even when the server drops the rest of the body
    const status = await new Promise<string>((resolve) => {
      const sock = connect(h.port, '127.0.0.1');
      let got = '';
      sock.on('data', (d) => (got += d.toString('latin1')));
      sock.on('error', () => {});
      sock.on('close', () => resolve(got.split('\r\n')[0]!));
      sock.write('POST /api/jobs HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=XB\r\nTransfer-Encoding: chunked\r\n\r\n');
      // just over the cap in all: little is left unread, so the answer is not lost to a reset
      const total = MAX_BLEND_BYTES + 64 * 1024 + 1;
      const chunks: Buffer[] = [];
      for (let left = total; left > 0; left -= 0x100000) {
        const n = Math.min(left, 0x100000);
        chunks.push(Buffer.concat([Buffer.from(`${n.toString(16)}\r\n`), Buffer.alloc(n, 65), Buffer.from('\r\n')]));
      }
      let i = 0;
      const pump = () => {
        while (i < chunks.length && sock.writable && sock.write(chunks[i]!)) i++;
        if (i < chunks.length && sock.writable) sock.once('drain', () => (i++, pump()));
      };
      pump();
    });
    expect(status).toBe('HTTP/1.1 413 Payload Too Large');
    expect(stored()).toEqual([]);
  });

  it('removes the upload when the job ends (cancelled), not later', async () => {
    const h = await boot();
    const { job_id } = (await (await h.send(BLEND)).json()) as { job_id: string };
    expect(stored()).toEqual([job_id]);
    expect((await fetch(`http://127.0.0.1:${h.port}/api/jobs/${job_id}/cancel`, { method: 'POST' })).status).toBe(200);
    expect(stored()).toEqual([]);
  });

  it('a failed write leaves no directory; start-up sweep removes only real leftovers, never recursively', () => {
    expect(() => store.save('jfail', null as unknown as Uint8Array)).toThrow();
    expect(stored()).toEqual([]);
    const id = (c: string) => `j${c.repeat(20)}`;
    const mk = (name: string, files: string[]) => (mkdirSync(join(root, name)), files.forEach((f) => writeFileSync(join(root, name, f), 'x')));
    mk(id('a'), ['scene.blend']); // a real leftover
    mk(id('b'), ['scene.blend', 'extra.txt']); // job-shaped, but holds something else
    mk('Documents', ['scene.blend']); // look-alike names
    mk('jshort', ['scene.blend']);
    mk(`${id('c')}x`, ['scene.blend']);
    writeFileSync(join(root, id('d')), 'a file'); // job-shaped name that is a file
    mkdirSync(join(root, 'elsewhere'));
    writeFileSync(join(root, 'elsewhere', 'scene.blend'), 'x');
    symlinkSync(join(root, 'elsewhere'), join(root, id('e'))); // ... or a symlink
    store.sweep();
    expect(stored().sort()).toEqual([id('b'), id('d'), id('e'), 'Documents', 'elsewhere', 'jshort', `${id('c')}x`].sort());
    expect(existsSync(join(root, 'elsewhere', 'scene.blend'))).toBe(true);
    expect(existsSync(join(root, id('b'), 'extra.txt'))).toBe(true);
  });
});
