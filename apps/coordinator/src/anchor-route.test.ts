import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnchorResponse, Hex, JobInfo, WorkerId } from '@framemesh/protocol';
import { createAnchorQueue } from './l1/anchor-queue.ts';
import { createFakeClock, createFakeL1 } from './l1/fake-l1.ts';
import { createRateLimiter } from './limits.ts';
import { connect as tcp } from 'node:net';
import { WebSocket } from 'ws';
import { emptyReputation, encodeReputation } from './l1/reputation.ts';
import { createApiServer } from './server.ts';
import type { ApiOptions } from './server.ts';

const W: WorkerId[] = ['w1', 'w2', 'w3'];
const open: Array<{ close(): Promise<void> }> = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function boot(withL1: boolean, rateLimit?: ApiOptions['rateLimit']) {
  const fake = createFakeL1();
  const dir = mkdtempSync(join(tmpdir(), 'fm-route-'));
  dirs.push(dir);
  const clock = createFakeClock();
  const anchors = createAnchorQueue({ l1: fake.l1, stateFile: join(dir, 's.json'), pollIntervalMs: 1000, pollLimitMs: 10_000, sleep: clock.sleep, now: clock.now });
  const api = createApiServer({
    payments: { check: async () => ({ ok: false }), pay: async () => ({ ok: false }), verify: async () => ({ verdict: 'PASS', ssim: 1, tile_score: 1, laplace_ratio: 1, verify_ms: 1 }) },
    references: { prepare: async () => {} },
    refs: { get: async () => ({ k: 0, x: 0, y: 0, ref_png: '', tile_png: '' }) },
    blobs: { read: () => undefined, take: () => {}, drop: () => {}, forget: () => {} } as unknown as ApiOptions['blobs'],
    tokens: Object.fromEntries(W.map((w) => [w, `${w}-token-aaaaaaaaaaaa`])) as Record<WorkerId, string>,
    workerNodes: Object.fromEntries(W.map((w, i) => [w, `0x02${`a${i + 1}`.repeat(32)}`])) as Record<WorkerId, Hex>,
    price: 100_000,
    maxFeeShannons: 6_000,
    ...(withL1 ? { anchors } : {}),
    ...(rateLimit ? { rateLimit } : {}),
  });
  open.push(api);
  const { port } = await api.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string) => fetch(base + path, { method: 'POST' });
  const submit = async () => ((await (await fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }) })).json()) as { job_id: string }).job_id;
  return { fake, anchors, base, post, submit, api, port };
}

describe('POST /api/jobs/:id/anchor', () => {
  it('404 for a job that does not exist, 400 for a malformed id', async () => {
    const { post } = await boot(true);
    expect((await post('/api/jobs/nosuchjob/anchor')).status).toBe(404);
    expect((await post('/api/jobs/bad%20id/anchor')).status).toBe(400);
  });

  it('409 for a job that is not finished, and nothing is sent', async () => {
    const { post, submit, fake } = await boot(true);
    const id = await submit(); // no workers: the job stays running
    const r = await post(`/api/jobs/${id}/anchor`);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'job is not finished' });
    expect(fake.sent).toHaveLength(0);
  });

  it('503 with a clear error when L1 is not configured', async () => {
    const { post, submit } = await boot(false);
    const id = await submit();
    await post(`/api/jobs/${id}/cancel`);
    const r = await post(`/api/jobs/${id}/anchor`);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'L1 is not configured' });
  });

  it('a finished job: the hash after the send, the same hash again, and the job shows the anchor', async () => {
    const { post, submit, base, fake } = await boot(true);
    const id = await submit();
    expect(((await (await fetch(`${base}/api/jobs/${id}`)).json()) as JobInfo).anchor).toBeUndefined();
    await post(`/api/jobs/${id}/cancel`);
    const first = await post(`/api/jobs/${id}/anchor`);
    expect(first.status).toBe(200);
    const { tx_hash } = (await first.json()) as AnchorResponse;
    expect(tx_hash).toMatch(/^0x[0-9a-f]{64}$/);
    const second = (await (await post(`/api/jobs/${id}/anchor`)).json()) as AnchorResponse;
    expect(second).toEqual({ tx_hash });
    await vi.waitFor(async () => expect(((await (await fetch(`${base}/api/jobs/${id}`)).json()) as JobInfo).anchor).toEqual({ tx_hash, status: 'committed' }));
    expect(fake.sent.filter((s) => s.kind === 'update')).toHaveLength(1);
  });

  it('429 with Retry-After once the anchor bucket of the client is empty; job creation has its own bucket', async () => {
    const { post, base } = await boot(true, createRateLimiter({ max: 2, windowMs: 60_000 }));
    expect((await post('/api/jobs/nosuchjob/anchor')).status).toBe(404);
    expect((await post('/api/jobs/nosuchjob/anchor')).status).toBe(404);
    const limited = await post('/api/jobs/nosuchjob/anchor');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    const created = await fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene_id: 'neon-fiber-crystal', frames: 1 }) });
    expect(created.status).toBe(200);
  });

  it('502 and nothing sent for a job whose receipt is already on chain but whose transactions are unknown (state restored from an older copy)', async () => {
    const { post, submit, fake } = await boot(true);
    const id = await submit();
    await post(`/api/jobs/${id}/cancel`);
    const empty = emptyReputation();
    fake.putReputation(`0x${'0a'.repeat(32)}` as Hex, encodeReputation({ ...empty, receipt: { job_id: id, verified: 0, failed: 0, cb_trips: 0, merkle_root: `0x${'00'.repeat(32)}` } }));
    expect((await post(`/api/jobs/${id}/anchor`)).status).toBe(502);
    expect(fake.sent).toHaveLength(0);
  });

  it('503 while the server is closing, before the job is even looked up', async () => {
    const { api, port } = await boot(true);
    // a paused worker socket holds the shutdown grace open; a plain socket opened before close() sends the request after it began
    const c = new WebSocket(`ws://127.0.0.1:${port}/ws/worker`);
    c.on('error', () => {});
    await new Promise((r) => c.once('open', r));
    c.send(JSON.stringify({ type: 'hello', worker: 'w1', node_id: `0x02${'a1'.repeat(32)}`, token: 'w1-token-aaaaaaaaaaaa' }));
    await new Promise((r) => c.once('message', r));
    c.pause();
    const sock = tcp(port, '127.0.0.1');
    await new Promise((r) => sock.once('connect', r));
    const reply = new Promise<string>((r) => {
      let got = '';
      sock.on('data', (d) => (got += d.toString()));
      sock.on('close', () => r(got));
    });
    const closing = api.close();
    sock.write('POST /api/jobs/nosuchjob/anchor HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    expect(await reply).toMatch(/^HTTP\/1\.1 503 /);
    c.terminate();
    await closing;
  });

  it('502 when the chain cannot take the anchor, and the failure is not cached', async () => {
    const { post, submit, fake } = await boot(true);
    const id = await submit();
    await post(`/api/jobs/${id}/cancel`);
    fake.failNextSends = 4; // the cell creation (1 try) and then all anchor attempts fail
    const r = await post(`/api/jobs/${id}/anchor`);
    expect(r.status).toBe(502);
    fake.failNextSends = 0;
    expect((await post(`/api/jobs/${id}/anchor`)).status).toBe(200);
  });
});
