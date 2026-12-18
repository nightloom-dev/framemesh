import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fixtures } from './fixtures.ts';
import { isWorkerMessage } from './index.ts';

describe('fixtures', () => {
  it('survive JSON.stringify/parse losslessly', () => {
    for (const [name, f] of Object.entries(fixtures)) {
      expect(JSON.parse(JSON.stringify(f)), name).toEqual(f);
    }
  });

  it('are consistent: aad and hex of the right length', () => {
    const { frame_encrypted: e } = fixtures.events;
    expect(e.aad).toBe(`${fixtures.workerMessages.frame_ready.job_id}:${e.k}:${fixtures.workerMessages.hello.node_id}`);
    expect(e.payment_hash).toHaveLength(66);
    expect(e.nonce).toHaveLength(2 + 24);
    expect(fixtures.events.frame_paid.preimage).toHaveLength(66);
    const sha = createHash('sha256').update(Buffer.from(fixtures.events.frame_paid.preimage.slice(2), 'hex')).digest('hex');
    expect(e.payment_hash).toBe(`0x${sha}`);
  });

  it('balances match the channels', () => {
    const { channels } = fixtures.networkInfo;
    const { artist, hub, workers } = fixtures.events.balances;
    const a = channels.find((c) => c.from === 'artist')!;
    const hubCh = channels.filter((c) => c.from === 'hub');
    expect(artist).toBe(a.local_balance);
    expect(hub).toBe(a.remote_balance + hubCh.reduce((s, c) => s + c.local_balance, 0));
    for (const c of hubCh) expect(workers[c.to as 'w1' | 'w2' | 'w3']).toBe(c.remote_balance);
    const { price } = fixtures.jobInfo;
    expect(a.capacity - artist).toBe(price + fixtures.events.frame_paid.fee);
  });
});

describe('isWorkerMessage', () => {
  const { hello, frame_ready, frame_error } = fixtures.workerMessages;

  it('true on fixtures', () => {
    for (const m of [hello, frame_ready, frame_error]) expect(isWorkerMessage(m)).toBe(true);
  });

  it('frame_ready: render_ms/encrypt_ms are optional, but when present must be finite numbers >= 0', () => {
    const bare: Record<string, unknown> = { ...frame_ready };
    delete bare.render_ms;
    delete bare.encrypt_ms;
    expect(isWorkerMessage(bare)).toBe(true);
    expect(isWorkerMessage({ ...bare, render_ms: 0 })).toBe(true);
    for (const v of [-1, NaN, Infinity, '5', null]) {
      expect(isWorkerMessage({ ...frame_ready, render_ms: v }), `render_ms ${String(v)}`).toBe(false);
      expect(isWorkerMessage({ ...frame_ready, encrypt_ms: v }), `encrypt_ms ${String(v)}`).toBe(false);
    }
  });

  it('false on corrupted ones', () => {
    const hidden = { ...frame_ready };
    Object.defineProperty(hidden, 'k', { value: -1, enumerable: false });
    const bad: unknown[] = [
      hidden,
      null,
      'hello',
      [hello],
      { ...hello, type: undefined },
      { ...hello, type: 'assign' },
      { ...frame_ready, k: '3' },
      { ...frame_ready, k: 1.5 },
      { ...hello, worker: 'w9' },
      { ...hello, node_id: hello.node_id.slice(2) },
      { ...frame_ready, nonce: '0xABCD' },
      { ...frame_error, extra: null },
      { ...frame_error, error: null },
      { type: 'hello', worker: 'w1', node_id: hello.node_id },
      { ...frame_ready, nonce: '0x' },
      { ...frame_ready, nonce: '0xabc' },
      { ...frame_error, job_id: 'a/../b' },
      { ...frame_error, job_id: '' },
      { ...frame_error, job_id: 'x'.repeat(65) },
      JSON.parse('{"type":"hello","worker":"w1","node_id":"0x02ab","hasOwnProperty":"token"}'),
      JSON.parse('{"type":"frame_error","job_id":"j","k":1,"propertyIsEnumerable":"error"}'),
      JSON.parse('{"type":"frame_error","job_id":"j","k":1,"__proto__":"error"}'),
    ];
    for (const m of bad) expect(isWorkerMessage(m), JSON.stringify(m)).toBe(false);
  });
});
