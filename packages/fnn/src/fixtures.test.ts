import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FNN_METHODS, FnnShapeError } from './index.ts';
import { checkFixture, loadFixture, type Fixture } from './fixtures.ts';

const root = join(import.meta.dirname, '..', 'fixtures');

describe('fixtures parse with the method decoders', () => {
  for (const source of ['reference', 'live']) {
    const dir = join(root, source);
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
    for (const f of files) {
      it(`${source}/${f}`, () => {
        const method = f.replace(/\.json$/, '') as (typeof FNN_METHODS)[number];
        expect(FNN_METHODS).toContain(method);
        const fixture = loadFixture(join(dir, f));
        expect(() => checkFixture(method, fixture)).not.toThrow();
        // the other recorded calls of the same method (`more`) must decode too
        for (const extra of (fixture as { more?: Fixture[] }).more ?? []) {
          expect(() => checkFixture(method, extra)).not.toThrow();
        }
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

  // AC-0.2. Stage 1 of the probe (no coins) recorded these; the rest need channels and are recorded in stage 2.
  const RECORDED = ['node_info', 'connect_peer', 'list_peers', 'list_channels', 'new_invoice', 'parse_invoice', 'get_payment', 'open_channel'] as const;
  it('every method with a recorded answer in fixtures/live is marked as live', () => {
    for (const m of RECORDED) {
      const f = JSON.parse(readFileSync(join(root, 'live', `${m}.json`), 'utf8')) as { _source: string; response?: unknown };
      expect(f._source).toMatch(/recorded from a live fnn v0\.10\.1 node/);
      expect('response' in f).toBe(true);
    }
  });
  it.todo('stage 2 (needs coins): recorded answers for accept_channel, update_channel and a successful send_payment');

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

  // Fixtures are public: identity values (keys, ids, hashes, invoices) must be masked to a low-entropy pattern.
  // Every string value is cut into alphanumeric tokens (so a multiaddr or a sentence is checked piece by piece);
  // a token of 16+ characters with entropy >= 3.0 per character is "unmasked". Only PascalCase words are exempt
  // (UPPER_SNAKE and lower_snake split into short tokens); any other letters-only token is checked like the rest.
  const entropy = (str: string) => {
    const n = new Map<string, number>();
    for (const ch of str) n.set(ch, (n.get(ch) ?? 0) + 1);
    return -[...n.values()].reduce((a, c) => a + (c / str.length) * Math.log2(c / str.length), 0);
  };
  const isWord = (t: string) => /^([A-Z][a-z]{1,15}){1,6}$/.test(t);
  const looksUnmasked = (str: string) =>
    str.split(/[^A-Za-z0-9]+/).some((t) => t.length >= 16 && !isWord(t) && entropy(t) >= 3.0);
  const strings = (v: unknown): string[] =>
    typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : typeof v === 'object' && v !== null ? Object.values(v).flatMap(strings) : [];

  it('no string value of any fixture looks like an unmasked identity value (entropy < 3.0 per character)', () => {
    for (const source of ['reference', 'live', 'live/extra']) {
      const dir = join(root, source);
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        for (const str of strings(JSON.parse(readFileSync(join(dir, f), 'utf8')))) {
          expect(looksUnmasked(str), `${source}/${f}: ${str.slice(0, 12)}…`).toBe(false);
        }
      }
    }
  });

  it('the entropy check does fail on an unmasked value', () => {
    expect(looksUnmasked('0x' + 'c3d7a9f1e5b2084d6a7f3e1c9b5d2a84f0e6c3b17a9d5e2f4c8b6a0d1e3f7952')).toBe(true);
    expect(looksUnmasked('0x' + 'ab'.repeat(32))).toBe(false);
    // a made-up base58 peer id that happens to be letters only, mixed case, not PascalCase words
    expect(looksUnmasked('QmXkTbWnPqRdZvJhLsGyCfAeMuNoKtVxBiDwEpSa')).toBe(true);
    expect(looksUnmasked('NegotiatingFunding')).toBe(false);
    expect(looksUnmasked('CHANNEL_V2_OPTIONAL final_htlc_minimum_expiry_delta')).toBe(false);
  });
});
