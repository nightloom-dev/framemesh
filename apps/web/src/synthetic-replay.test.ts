// Читает записанный на диск Replay (npm run replay:synthetic) и проверяет его настоящим verifyFrame.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodePng, fromBase64, verifyFrame } from '@framemesh/protocol';
import type { FrameRefs, JobEvent, ReplayManifest } from '@framemesh/protocol';

const dir = new URL('../public/replay/synthetic/', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, dir));
const jsonl = <T>(p: string): T[] => read(p).toString().trim().split('\n').map((l) => JSON.parse(l) as T);
const manifest = JSON.parse(read('manifest.json').toString()) as ReplayManifest;
const events = jsonl<JobEvent>('events.jsonl');
const of = <T extends JobEvent['type']>(t: T) => events.filter((e): e is Extract<JobEvent, { type: T }> => e.type === t);

describe('synthetic replay', () => {
  it('verifyFrame по каждому оплаченному кадру: честные PASS, W2 на кадре 5 — GCM_AUTH_FAIL', async () => {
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
      expect(of('frame_verified').find((v) => v.k === enc.k && v.ts > enc.ts)!.verdict).toBe(r.verdict);
      if (!bad) {
        // тайл — точный кроп расшифрованного кадра; эталон — той же пропорции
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

  it('circuit_breaker и переназначение кадра 5', () => {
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

  it('балансы: Δartist = −(Δworkers + Δhub) до shannon, комиссия 5%', () => {
    const [first, ...rest] = of('balances');
    if (!first) throw new Error("no balances");
    expect(rest).toHaveLength(manifest.frames + 1);
    for (const b of rest) {
      const dw = b.workers.w1 + b.workers.w2 + b.workers.w3;
      expect(first.artist - b.artist).toBe(dw + (b.hub - first.hub));
    }
    const last = rest.at(-1)!;
    expect(first.artist - last.artist).toBe((manifest.frames + 1) * 15_750_000);
    expect(last.hub - first.hub).toBe((manifest.frames + 1) * 750_000);
    expect(last.workers.w2).toBe(of('frame_encrypted').filter((e) => e.worker === 'w2').length * 15_000_000); // платёж до вердикта: W2 получил и за кадр 5
  });

  it('ts не убывают, метрик по строке на проверку, размер ≤ 3 МБ', () => {
    expect(events.map((e) => e.ts)).toEqual([...events.map((e) => e.ts)].sort((a, b) => a - b));
    expect(jsonl('metrics.jsonl')).toHaveLength(manifest.frames + 1);
    expect(manifest.network.nodes).toHaveLength(5);
    const size = (['', 'blobs/', 'refs/'] as const).flatMap((d) =>
      readdirSync(new URL(d, dir)).map((f) => statSync(new URL(d + f, dir))).filter((s) => s.isFile()).map((s) => s.size),
    ).reduce((a, b) => a + b, 0);
    expect(size).toBeLessThanOrEqual(3 * 1024 * 1024);
  });
});
