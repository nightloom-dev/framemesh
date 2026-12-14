import { describe, expect, it } from 'vitest';
import { createMasker, usedNumbers } from '../scripts/mask.ts';

const REAL_PEER = 'QmdyQWjPtbK4NWWsvy8s69NGJaQULwgeQDT5ZpNDrTNaeV';
const HEX32 = (c: string) => `0x${c.repeat(64)}`;
const REAL_HEX = (n: number) => `0x${n.toString(16).padStart(2, '0')}4f9ab1c07d33e5a2b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4`.slice(0, 66);

describe('masking of network addresses', () => {
  const m = createMasker({ keepIps: ['54.179.226.154'] });
  const addr = (ip: string, port = 8228) => `/ip4/${ip}/tcp/${port}/p2p/${REAL_PEER}`;

  it('every non-loopback IPv4 address is replaced, port included; loopback and the release bootnodes stay', () => {
    const out = m.maskString(addr('198.51.100.7', 8238));
    expect(out).toMatch(/^\/ip4\/203\.0\.113\.1\/tcp\/8228\/p2p\/Qm/);
    expect(out).not.toContain('198.51.100.7');
    expect(m.maskString(addr('127.0.0.1', 18328))).toContain('/ip4/127.0.0.1/tcp/18328/');
    expect(m.maskString(addr('54.179.226.154'))).toContain('/ip4/54.179.226.154/tcp/8228/');
  });
  it('one real address is one masked address, two real addresses are two', () => {
    expect(m.maskString(addr('198.51.100.7'))).toContain('203.0.113.1/');
    expect(m.maskString(addr('198.51.100.8'))).toContain('203.0.113.2/');
    expect(m.maskString(addr('198.51.100.7'))).toContain('203.0.113.1/');
  });
  it('IPv6 and DNS addresses are masked too; loopback ::1 stays', () => {
    const out = m.maskString('/ip6/2a01:4f8:c17:1234::2/tcp/8228 /dns4/node.example.org/tcp/8228 /dns/other.example.net/tcp/1 /ip6/::1/tcp/1');
    expect(out).not.toMatch(/2a01|example/);
    expect(out).toMatch(/\/ip6\/2001:db8::[0-9a-f]+\/tcp\/8228 \/dns4\/host\d+\.invalid\/tcp\/8228 \/dns\/host\d+\.invalid\/tcp\/1 \/ip6\/::1\/tcp\/1/);
  });
  it('maskAddresses leaves the other identity values alone and is idempotent', () => {
    const v = { a: addr('198.51.100.7'), b: HEX32('a') };
    const once = createMasker().maskAddresses(v) as typeof v;
    expect(once.b).toBe(v.b);
    expect(once.a).not.toContain('198.51.100.7');
    expect(createMasker().maskAddresses(once)).toEqual(once);
  });
  it('a masker started on masked files continues the address numbers', () => {
    const first = createMasker();
    const out = first.maskString(addr('198.51.100.7'));
    const second = createMasker({ existing: [{ x: out }] });
    expect(second.maskString(addr('198.51.100.8'))).toContain('203.0.113.2/');
  });
});

describe('masking of identity values: one number per real value, across runs', () => {
  it('equal real values get equal masks, different ones different masks, case and prefix are kept', () => {
    const m = createMasker();
    const [a, b] = [m.maskString(REAL_HEX(1)), m.maskString(REAL_HEX(2))];
    expect(a).not.toBe(b);
    expect(m.maskString(REAL_HEX(1))).toBe(a);
    expect(a).toMatch(/^0x[0-9a-f]{64}$/);
    expect(m.maskString(REAL_PEER)).toMatch(/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/);
    expect(m.maskString(REAL_PEER)).not.toContain('dyQW');
  });
  it('a second run over the files of the first never reuses a mask of the first', () => {
    const run1 = createMasker();
    const files1 = [{ x: run1.maskString(REAL_HEX(1)), y: run1.maskString(REAL_PEER), z: run1.maskString(REAL_HEX(2)) }];
    expect(usedNumbers(files1)[0]).toBe(2);
    const run2 = createMasker({ existing: files1 });
    const out2 = [run2.maskString(REAL_HEX(3)), run2.maskString(REAL_HEX(4)), run2.maskString('QmAbCdEfGhJkLmNpQrStUvWxYz123456789abcdefghijk')];
    const all1 = Object.values(files1[0]!);
    for (const o of out2) expect(all1).not.toContain(o);
    expect(new Set(out2).size).toBe(3);
  });
  it('the hex of a node key keeps its first byte, and numbering still decodes', () => {
    const key = `02${'ab12cd34'.repeat(8)}`;
    const m = createMasker();
    const out = m.maskString(key);
    expect(out).toMatch(/^02[0-9a-f]{64}$/);
    expect(usedNumbers([out])[0]).toBe(0);
  });
});
