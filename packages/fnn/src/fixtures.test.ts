import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hexToBytes, sha256 } from '@framemesh/protocol';
import { FNN_METHODS, FnnShapeError } from './index.ts';
import { checkFixture, loadFixture, type Fixture } from './fixtures.ts';

const root = join(import.meta.dirname, '..', 'fixtures');
/** The one unmasked file of fixtures/live (a known-answer pair, see fixtures/README.md): not a method answer, not subject to the masking tests. */
const UNMASKED = 'paid-pair.json';
/** The fixture files that the masking and decoding tests look at: every .json except UNMASKED. */
const maskedJson = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.json') && f !== UNMASKED);

describe('fixtures parse with the method decoders', () => {
  for (const source of ['reference', 'live']) {
    const dir = join(root, source);
    const files = existsSync(dir) ? maskedJson(dir) : [];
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

  // AC-0.2. Stage 1 of the probe (no coins) and stage 2 (channels, a paid payment) recorded these: every RPC method the stand uses.
  const RECORDED = ['node_info', 'connect_peer', 'list_peers', 'list_channels', 'new_invoice', 'parse_invoice', 'get_payment', 'open_channel', 'send_payment', 'update_channel'] as const;
  it('every method with a recorded answer in fixtures/live is marked as live', () => {
    for (const m of RECORDED) {
      const f = JSON.parse(readFileSync(join(root, 'live', `${m}.json`), 'utf8')) as { _source: string; response?: unknown };
      expect(f._source).toMatch(/recorded from a live fnn v0\.10\.1 node/);
      expect('response' in f).toBe(true);
    }
  });
  it('accept_channel is recorded as the live error (a live node accepts on its own: no pending request to accept)', () => {
    const f = JSON.parse(readFileSync(join(root, 'live', 'accept_channel.json'), 'utf8')) as { _source: string; error?: { message: string } };
    expect(f._source).toMatch(/recorded from a live fnn v0\.10\.1 node/);
    expect(f.error?.message).toMatch(/No channel with temp id/);
  });
  it('the paid payments are recorded: Created, Inflight, Success with the preimage, fee = ceil(5 %), the refusals and the repeats', () => {
    const send = JSON.parse(readFileSync(join(root, 'live', 'send_payment.json'), 'utf8')) as Fixture & { more: Fixture[] };
    const sends = [send, ...send.more];
    const fees = sends.flatMap((f) => (f.response === undefined ? [] : [(checkFixture('send_payment', f) as { status: string; fee: number })]));
    expect(fees.map((p) => p.status)).toEqual(['Created', 'Created']);
    expect(fees.map((p) => p.fee).sort()).toEqual([50_000_000, 50_000_001]); // 10 CKB, and 1 000 000 001 shannon rounded up
    const odd = sends.find((f) => (f as { request: { timeout?: string } }).request.timeout === '0x1' && f.response !== undefined);
    expect(odd).toBeDefined(); // timeout_seconds 1 is accepted
    const errors = sends.flatMap((f) => (f.error === undefined ? [] : [JSON.stringify(f.error)]));
    expect(errors.filter((e) => e.includes('PathFind error: no path found'))).toHaveLength(3); // no max_fee_rate, rate 49, one shannon too little
    // each of the three refusals is tied to its own request (request and error sit side by side in `more`): no rate, rate 49, one shannon below the fee
    const noPath = sends.filter((f) => JSON.stringify(f.error ?? '').includes('PathFind error: no path found')).map((f) => f.request as { max_fee_rate?: string; max_fee_amount?: string });
    expect(noPath.map((r) => [r.max_fee_rate, r.max_fee_amount])).toEqual([[undefined, '0x2faf080'], ['0x31', '0x3b9aca00'], ['0x32', '0x2faf07f']]);
    // retry after Failed: the same invoice refused with no path, then accepted as a new session (the refusal comes right before the accepted request)
    const at = sends.findIndex((f) => f.response !== undefined && sends[sends.indexOf(f) - 1]?.error !== undefined && (sends[sends.indexOf(f) - 1]!.request as { invoice: string }).invoice === (f.request as { invoice: string }).invoice);
    expect(at).toBeGreaterThan(0);
    expect(errors.some((e) => e.includes('Payment session already exists'))).toBe(true);
    expect(errors.some((e) => e.includes('Insufficient balance: max outbound liquidity 0'))).toBe(true);
    const got = JSON.parse(readFileSync(join(root, 'live', 'get_payment.json'), 'utf8')) as Fixture & { more: Fixture[] };
    const all = [got, ...got.more].flatMap((f) => (f.response === undefined ? [] : [checkFixture('get_payment', f) as { status: string; preimage: string | null; fee: number }]));
    expect(all.map((p) => p.status)).toEqual(expect.arrayContaining(['Failed', 'Inflight', 'Success']));
    expect(all.filter((p) => p.status === 'Success').map((p) => p.fee).sort()).toEqual([50_000_000, 50_000_001]);
    for (const p of all.filter((x) => x.status === 'Success')) expect(p.preimage).toMatch(/^0x[0-9a-f]{64}$/);
  });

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
      for (const f of maskedJson(dir)) {
        for (const str of strings(JSON.parse(readFileSync(join(dir, f), 'utf8')))) {
          expect(looksUnmasked(str), `${source}/${f}: ${str.slice(0, 12)}…`).toBe(false);
        }
      }
    }
  });

  it('exactly paid-pair.json is left out of the masking tests, and nothing else', () => {
    const left = ['reference', 'live', 'live/extra'].flatMap((d) => readdirSync(join(root, d)).filter((f) => f.endsWith('.json') && !maskedJson(join(root, d)).includes(f)));
    expect(left).toEqual(['paid-pair.json']);
  });

  it('the entropy check does fail on an unmasked value', () => {
    expect(looksUnmasked('0x' + 'c3d7a9f1e5b2084d6a7f3e1c9b5d2a84f0e6c3b17a9d5e2f4c8b6a0d1e3f7952')).toBe(true);
    expect(looksUnmasked('0x' + 'ab'.repeat(32))).toBe(false);
    // a made-up base58 peer id that happens to be letters only, mixed case, not PascalCase words
    expect(looksUnmasked('QmXkTbWnPqRdZvJhLsGyCfAeMuNoKtVxBiDwEpSa')).toBe(true);
    expect(looksUnmasked('NegotiatingFunding')).toBe(false);
    expect(looksUnmasked('CHANNEL_V2_OPTIONAL final_htlc_minimum_expiry_delta')).toBe(false);
  });

  // One mask means one real value across all files (stage 1 and stage 2 are masked in separate runs: the numbering continues).
  const liveFiles = () => ['live', 'live/extra'].flatMap((d) => maskedJson(join(root, d)).map((x) => JSON.parse(readFileSync(join(root, d, x), 'utf8')) as unknown));
  const KEY_KIND: Record<string, string> = {
    channel_id: 'channel id', temporary_channel_id: 'channel id', payment_hash: 'payment hash', payment_preimage: 'preimage',
    pubkey: 'node key', node_id: 'node key', channel_outpoint: 'outpoint', funding_tx: 'funding tx',
  };
  const tokensOf = (v: unknown, kind: string | undefined, out: [string, string][]): void => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(/temp id Hash256\((0x[0-9a-f]+)\)/g)) out.push([m[1]!, 'channel id']);
      for (const m of v.matchAll(/session[^()]*Hash256\((0x[0-9a-f]+)\)/g)) out.push([m[1]!, 'payment hash']);
      if (kind && /^(0x)?[0-9a-fA-F]{16,}$/.test(v)) out.push([v.toLowerCase().replace(/^0x/, ''), kind]);
    } else if (Array.isArray(v)) v.forEach((x) => tokensOf(x, kind, out));
    else if (typeof v === 'object' && v !== null) for (const [k, x] of Object.entries(v)) tokensOf(x, KEY_KIND[k] ?? undefined, out);
  };
  it('no mask is shared by two kinds of value across the live fixtures (a channel id is never a payment hash, a node key never a channel)', () => {
    const kinds = new Map<string, Set<string>>();
    const out: [string, string][] = [];
    for (const f of liveFiles()) tokensOf(f, undefined, out);
    for (const [tok, kind] of out) kinds.set(tok.replace(/^0x/, ''), (kinds.get(tok.replace(/^0x/, '')) ?? new Set()).add(kind));
    expect(out.length).toBeGreaterThan(50);
    for (const [tok, k] of kinds) expect([...k], `mask ${tok.slice(0, 12)}…`).toHaveLength(1);
  });
  it('a peer id mask is one peer: never both one of our loopback nodes and an external address', () => {
    const where = new Map<string, Set<string>>();
    for (const str of strings(liveFiles())) {
      for (const m of str.matchAll(/\/ip4\/([\d.]+)\/tcp\/\d+\/p2p\/(Qm\w+)/g)) {
        const set = where.get(m[2]!) ?? new Set<string>();
        set.add(m[1]!.startsWith('127.') ? 'ours' : 'external');
        where.set(m[2]!, set);
      }
    }
    expect(where.size).toBeGreaterThan(5);
    for (const [id, s] of where) expect([...s], `peer ${id.slice(0, 8)}…`).toHaveLength(1);
  });
  it('no live fixture holds a non-loopback IP except the public Pudge bootnodes and documentation addresses', () => {
    const allowed = /^(127\.|203\.0\.113\.|54\.179\.226\.154$|16\.163\.7\.105$)/;
    const ips = strings(liveFiles()).flatMap((str) => [...str.matchAll(/\/ip4\/([\d.]+)\//g)].map((m) => m[1]!));
    expect(ips.length).toBeGreaterThan(5);
    for (const ip of ips) expect(allowed.test(ip), ip).toBe(true);
    expect(strings(liveFiles()).some((str) => /\/ip6\/|\/dns/.test(str) && !/\/ip6\/(::1|2001:db8)|\/dns\d?\/host\d+\.invalid/.test(str))).toBe(false);
  });

  it('paid-pair.json: one real paid invoice, SHA-256(payment_preimage) = payment_hash, and nothing else in the file', async () => {
    const f = JSON.parse(readFileSync(join(root, 'live', UNMASKED), 'utf8')) as Record<string, string>;
    expect(Object.keys(f).sort()).toEqual(['_source', 'hash_algorithm', 'payment_hash', 'payment_preimage']);
    expect(f.hash_algorithm).toBe('sha256');
    expect(f._source).toMatch(/real paid invoice.*Pudge.*2026-12-14.*NOT masked.*AC-1/s);
    expect(f.payment_preimage).toMatch(/^0x[0-9a-f]{64}$/);
    expect(await sha256(hexToBytes(f.payment_preimage!))).toBe(f.payment_hash);
  });
});
