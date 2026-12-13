import { describe, expect, it } from 'vitest';
import { fixtures } from './fixtures.ts';
import { isWorkerMessage } from './index.ts';

describe('fixtures', () => {
  it('переживают JSON.stringify/parse без потерь', () => {
    for (const [name, f] of Object.entries(fixtures)) {
      expect(JSON.parse(JSON.stringify(f)), name).toEqual(f);
    }
  });

  it('согласованы: aad и hex нужной длины', () => {
    const { frame_encrypted: e } = fixtures.events;
    expect(e.aad).toBe(`${fixtures.workerMessages.frame_ready.job_id}:${e.k}:${fixtures.workerMessages.hello.node_id}`);
    expect(e.payment_hash).toHaveLength(66);
    expect(e.nonce).toHaveLength(2 + 24);
    expect(fixtures.events.frame_paid.preimage).toHaveLength(66);
  });
});

describe('isWorkerMessage', () => {
  const { hello, frame_ready, frame_error } = fixtures.workerMessages;

  it('true на фикстурах', () => {
    for (const m of [hello, frame_ready, frame_error]) expect(isWorkerMessage(m)).toBe(true);
  });

  it('false на испорченных', () => {
    const bad: unknown[] = [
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
    ];
    for (const m of bad) expect(isWorkerMessage(m), JSON.stringify(m)).toBe(false);
  });
});
