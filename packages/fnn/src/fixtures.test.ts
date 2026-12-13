import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FNN_METHODS, FnnShapeError } from './index.ts';
import { checkFixture, loadFixture } from './fixtures.ts';

const root = join(import.meta.dirname, '..', 'fixtures');

describe('fixtures parse with the method decoders', () => {
  for (const source of ['reference', 'live']) {
    const dir = join(root, source);
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
    for (const f of files) {
      it(`${source}/${f}`, () => {
        const method = f.replace(/\.json$/, '') as (typeof FNN_METHODS)[number];
        expect(FNN_METHODS).toContain(method);
        expect(() => checkFixture(method, loadFixture(join(dir, f)))).not.toThrow();
      });
    }
  }

  it('every method has a hand-written reference fixture that says so', () => {
    for (const m of FNN_METHODS) {
      const p = join(root, 'reference', `${m}.json`);
      expect(existsSync(p)).toBe(true);
      expect((JSON.parse(readFileSync(p, 'utf8')) as { _source: string })._source).toMatch(/NOT recorded/);
    }
  });

  // AC-0.2: the live-probe task turns this on (replace `todo` with `it`) once fixtures/live holds a recorded answer per method.
  it.todo('every method has a recorded answer in fixtures/live');

  it('a response of the wrong shape is rejected', () => {
    const f = loadFixture(join(root, 'reference', 'get_payment.json'));
    expect(() => checkFixture('get_payment', { ...f, response: { ...(f.response as object), status: 'success' } })).toThrow(FnnShapeError);
    expect(() => checkFixture('node_info', { request: {}, response: { version: 1 } })).toThrow(FnnShapeError);
  });

  it('normalises what the node prints', () => {
    const info = checkFixture('node_info', loadFixture(join(root, 'reference', 'node_info.json'))) as { node_id: string };
    expect(info.node_id).toBe(`0x${'02'.repeat(33)}`);
    const ch = checkFixture('list_channels', loadFixture(join(root, 'reference', 'list_channels.json'))) as { funding_tx: string; local_balance: number }[];
    expect(ch[0]?.funding_tx).toBe(`0x${'ab'.repeat(32)}`);
    expect(ch[0]?.local_balance).toBe(100_000_000);
  });
});
