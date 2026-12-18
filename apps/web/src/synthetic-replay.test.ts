// Reads the Replay recorded to disk (npm run replay:synthetic) and checks it with the real verifyFrame.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodePng, fromBase64, verifyFrame } from '@framemesh/protocol';
import { initialJobView, jobReducer } from './state/job.ts';
import type { FrameRefs, JobEvent, ReplayManifest } from '@framemesh/protocol';

const dir = new URL('../public/replay/synthetic/', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, dir));
const jsonl = <T>(p: string): T[] => read(p).toString().trim().split('\n').map((l) => JSON.parse(l) as T);
const manifest = JSON.parse(read('manifest.json').toString()) as ReplayManifest;
const events = jsonl<JobEvent>('events.jsonl');
const of = <T extends JobEvent['type']>(t: T) => events.filter((e): e is Extract<JobEvent, { type: T }> => e.type === t);

// verifyFrame over 13 frames at 480×270: under load (parallel test runs, CI) it does not fit the default 5 s
describe('synthetic replay', { timeout: 30_000 }, () => {
  it('verifyFrame on every paid frame: honest ones PASS, W2 on frame 5 is GCM_AUTH_FAIL', async () => {
    const paid = of('frame_paid');
    expect(paid).toHaveLength(manifest.frames + 1);
    for (const enc of of('frame_encrypted')) {
      const { preimage } = paid.find((p) => p.k === enc.k && p.ts > enc.ts)!;
      const refs = JSON.parse(read(`refs/${enc.payment_hash}.json`).toString()) as FrameRefs;
      const r = await verifyFrame({
        ct: read(`blobs/${enc.payment_hash}.bin`), nonce: enc.nonce, aad: enc.aad, payment_hash: enc.payment_hash,
        preimage, ref_png: fromBase64(refs.ref_png), tile_png: fromBase64(refs.tile_png), x: refs.x, y: refs.y,
      });
      const bad = enc.k === 5 && enc.worker === 'w2';
      expect(r.verdict, `k=${enc.k} ${enc.worker}`).toBe(bad ? 'GCM_AUTH_FAIL' : 'PASS');
      const ev = of('frame_verified').find((v) => v.k === enc.k && v.ts > enc.ts)!;
      expect(ev.verdict).toBe(r.verdict);
      if (!bad) {
        for (const m of ['ssim', 'tile_score', 'laplace_ratio'] as const) {
          expect(r[m]).not.toBeNull();
          expect(Math.abs(ev[m]! - r[m]!), `k=${enc.k} ${m}`).toBeLessThan(1e-9);
        }
      }
      if (!bad) {
        // the tile is an exact crop of the decrypted frame; the reference render has the same aspect ratio
        const frame = await decodePng(r.png!);
        const tile = await decodePng(fromBase64(refs.tile_png));
        const ref = await decodePng(fromBase64(refs.ref_png));
        expect([frame.width, frame.height, ref.width, ref.height]).toEqual([480, 270, 128, 72]);
        for (let j = 0; j < 64; j++)
          expect(frame.data.subarray(((refs.y + j) * 480 + refs.x) * 4, ((refs.y + j) * 480 + refs.x + 64) * 4))
            .toEqual(tile.data.subarray(j * 64 * 4, (j + 1) * 64 * 4));
      }
    }
  });

  it('circuit_breaker and reassignment of frame 5', () => {
    const cb = of('circuit_breaker');
    expect(cb).toMatchObject([{ k: 5, worker: 'w2', reason: 'GCM_AUTH_FAIL', loss: 15_750_000 }]);
    const assigned = of('frame_assigned').filter((a) => a.k === 5);
    expect(assigned.map((a) => a.worker)).toHaveLength(2);
    expect(assigned[0]?.worker).toBe('w2');
    expect(assigned[1]?.worker).not.toBe('w2');
    expect(assigned[1]?.ts).toBeGreaterThan(cb[0]!.ts);
    expect(of('frame_verified').filter((v) => v.k === 5).map((v) => v.verdict)).toEqual(['GCM_AUTH_FAIL', 'PASS']);
    expect(of('frame_verified').find((v) => v.verdict === 'GCM_AUTH_FAIL')).toMatchObject({ ssim: null, tile_score: null });
  });

  it('balances in ts order: a snapshot after each payment, Δartist = −(Δworkers + Δhub) to the shannon', () => {
    const ARTIST0 = 100_000_000_000;
    const HUB0 = 30_000_000_000;
    const fee = (manifest.price * 50_000) / 1_000_000;
    const paidBy: Record<string, number> = { w1: 0, w2: 0, w3: 0 };
    const encWorker = new Map<number, string>();
    let n = 0;
    let prev: Extract<JobEvent, { type: 'balances' }> | undefined;
    for (const e of events) {
      if (e.type === 'frame_encrypted') encWorker.set(e.k, e.worker);
      if (e.type === 'frame_paid') {
        n++;
        paidBy[encWorker.get(e.k)!]!++;
      }
      if (e.type !== 'balances') continue;
      expect(e.artist).toBe(ARTIST0 - n * (manifest.price + fee));
      expect(e.hub).toBe(HUB0 + n * fee); // A-3: sum of the Hub's local_balance over channels
      for (const w of ['w1', 'w2', 'w3'] as const) expect(e.workers[w]).toBe(manifest.price * paidBy[w]!);
      expect(ARTIST0 - e.artist).toBe(e.workers.w1 + e.workers.w2 + e.workers.w3 + (e.hub - HUB0));
      if (prev) {
        expect(e.artist).toBeLessThanOrEqual(prev.artist);
        for (const w of ['w1', 'w2', 'w3'] as const) expect(e.workers[w]).toBeGreaterThanOrEqual(prev.workers[w]);
      }
      prev = e;
    }
    expect(n).toBe(manifest.frames + 1);
    expect(of('balances')).toHaveLength(n + 1);
    expect(prev!.workers.w2).toBe(paidBy.w2! * manifest.price); // payment precedes the verdict: W2 was paid for frame 5 too
  });

  it('the retry of frame 5 gets a different tile', () => {
    const hashes = of('frame_encrypted').filter((e) => e.k === 5).map((e) => e.payment_hash);
    expect(hashes).toHaveLength(2);
    const [a, b] = hashes.map((h) => JSON.parse(read(`refs/${h}.json`).toString()) as FrameRefs);
    expect([a!.x, a!.y]).not.toEqual([b!.x, b!.y]);
  });

  it('events pass through jobReducer: two attempts of frame 5, one breaker, final balances', () => {
    const view = events.reduce(jobReducer, initialJobView);
    expect(view.frames[5]).toHaveLength(2);
    expect(view.frames[5]!.map((a) => a.verdict)).toEqual(['GCM_AUTH_FAIL', 'PASS']);
    expect(view.breakers).toHaveLength(1);
    expect(view.done).toBe(true);
    const { artist, hub, workers } = of('balances').at(-1)!;
    expect(view.balances).toEqual({ artist, hub, workers });
  });

  it('ts never decrease, one metrics line per check, size ≤ 3 MB', () => {
    expect(events.map((e) => e.ts)).toEqual([...events.map((e) => e.ts)].sort((a, b) => a - b));
    expect(jsonl('metrics.jsonl')).toHaveLength(manifest.frames + 1);
    expect(manifest.network.nodes).toHaveLength(5);
    const size = (['', 'blobs/', 'refs/'] as const).flatMap((d) =>
      readdirSync(new URL(d, dir)).map((f) => statSync(new URL(d + f, dir))).filter((s) => s.isFile()).map((s) => s.size),
    ).reduce((a, b) => a + b, 0);
    expect(size).toBeLessThanOrEqual(3 * 1024 * 1024);
  });
});
