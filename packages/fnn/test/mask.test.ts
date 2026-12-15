import { describe, expect, it } from 'vitest';
import { createMasker, fill, usedNumbers } from '../scripts/mask.ts';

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
    const out = m.maskString('/ip6/2001:db8:c17:1234::2/tcp/8228 /dns4/node.example.org/tcp/8228 /dns/other.example.net/tcp/1 /ip6/::1/tcp/1');
    expect(out).not.toMatch(/c17|example/);
    expect(out).toMatch(/\/ip6\/2001:db8::[0-9a-f]+\/tcp\/8228 \/dns4\/host\d+\.invalid\/tcp\/8228 \/dns\/host\d+\.invalid\/tcp\/1 \/ip6\/::1\/tcp\/1/);
  });
  it('udp multiaddresses, bare ip:port and [ip6]:port are masked like tcp ones, with the same number per real host', () => {
    const m2 = createMasker({ keepIps: ['192.0.2.50'] });
    const out = m2.maskString('/ip4/198.51.100.7/udp/9999 198.51.100.7:8238 198.51.100.8:1 [2001:db8:c17::5]:7000 /ip4/198.51.100.7/tcp/1 127.0.0.1:18328 192.0.2.50:8228');
    expect(out).toBe('/ip4/203.0.113.1/udp/8228 203.0.113.1:8228 203.0.113.2:8228 [2001:db8::3]:8228 /ip4/203.0.113.1/tcp/8228 127.0.0.1:18328 192.0.2.50:8228');
    expect(m2.maskString(out)).toBe(out); // idempotent
    expect((m2.maskAddresses({ a: '198.51.100.9:80' }) as { a: string }).a).toBe('203.0.113.4:8228');
  });
  it('an address inside a URL is masked too; a longer dotted number and a time of day are not addresses', () => {
    const m3 = createMasker();
    expect(m3.maskString('http://198.51.100.7:8227/ ws://198.51.100.8:8228 tcp://198.51.100.7:9')).toBe('http://203.0.113.1:8228/ ws://203.0.113.2:8228 tcp://203.0.113.1:8228');
    expect(m3.maskString('http://[2001:db8:c17::6]:8228/')).toBe('http://[2001:db8::3]:8228/');
    expect(m3.maskString('http://127.0.0.1:8227 1.2.3.4.5:80 version 0.10.1 at 12:30')).toBe('http://127.0.0.1:8227 1.2.3.4.5:80 version 0.10.1 at 12:30');
  });
  it('a second run continues the host numbers after bare and udp addresses too', () => {
    const out = createMasker().maskString('198.51.100.7:1 /ip4/198.51.100.8/udp/2');
    expect(createMasker({ existing: [out] }).maskString('198.51.100.9:3')).toBe('203.0.113.3:8228');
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

describe('masks never repeat: a counter past the capacity of its alphabet throws', () => {
  const HEX_LOWER = '0123456789abcdef', HEX_UPPER = '0123456789ABCDEF';
  const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l', B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const kinds: { name: string; cap: number; masked: (id: number) => string; real: [string, string] }[] = [
    { name: 'lower hex', cap: 256, masked: (id) => `0x${fill(64, id, HEX_LOWER)}`, real: [REAL_HEX(1), REAL_HEX(2)] },
    { name: 'upper hex', cap: 256, masked: (id) => fill(64, id, HEX_UPPER), real: ['AB12CD34'.repeat(8), 'CD34AB12'.repeat(8)] },
    { name: 'invoice', cap: 1024, masked: (id) => `fibt1${fill(60, id, BECH)}`, real: [`fibt1${'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.repeat(2).slice(0, 60)}`, `fibt1${'l7aum6ech45nj3s0wdv2tf8x9yrzpq'.repeat(2).slice(0, 60)}`] },
    { name: 'peer id', cap: 3364, masked: (id) => `Qm${fill(44, id, B58)}`, real: [REAL_PEER, 'QmAbCdEfGhJkLmNpQrStUvWxYz123456789abcdefghijk'] },
  ];
  for (const k of kinds) {
    it(`${k.name}: the last number that fits (${k.cap - 1}) works, the next one throws`, () => {
      const fresh = () => createMasker({ existing: [{ x: k.masked(k.cap - 3) }] });
      const m = fresh();
      expect(m.maskString(k.real[0])).toBe(k.masked(k.cap - 2));
      expect(m.maskString(k.real[1])).toBe(k.masked(k.cap - 1));
      expect(() => m.maskString('0x' + 'deadbeef12345678'.repeat(4))).toThrow(/does not fit/);
      expect(() => fill(8, k.cap, k.name === 'peer id' ? B58 : HEX_LOWER)).toThrow(/does not fit/);
    });
  }
  it('invoice and hex capacities: fill itself accepts exactly set.length ** 2 numbers', () => {
    expect(fill(4, 1023, BECH)).toBe('llll');
    expect(() => fill(4, 1024, BECH)).toThrow(/does not fit/);
    expect(() => fill(4, 3364, B58)).toThrow(/does not fit/);
  });
  it('IPv4 documentation hosts: 203.0.113.255 is the last one, the next throws', () => {
    const m = createMasker({ existing: [{ x: '/ip4/203.0.113.254/tcp/8228' }] });
    expect(m.maskString('/ip4/198.51.100.1/tcp/1')).toBe('/ip4/203.0.113.255/tcp/8228');
    expect(() => m.maskString('198.51.100.2:5')).toThrow(/does not fit/);
  });
});
