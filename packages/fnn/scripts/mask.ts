// Masking of identity values for the live fixtures (used by record-live.ts and its tests).
// Guarantees: within one run a real value keeps one mask, and a mask never stands for two values in any committed file
// (a new run numbers after the highest mask already there; it throws when a counter outgrows its alphabet).
// Does not: the same real value may get a different mask in another run; it finds no value it has no pattern for (the entropy test is the net).
// Each token keeps its length, prefix, charset and letter case; the rest becomes a two-character repeating pattern chosen by a counter.
// Network addresses: every non-loopback /ip4/ (tcp, udp), /ip6/, /dns* host and bare ip:port / [ip6]:port becomes a documentation address
// (RFC 5737/3849), except the bootnodes of the release config (public constants, passed as `keepIps`).
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const HEX_LOWER = '0123456789abcdef', HEX_UPPER = '0123456789ABCDEF';

export const fill = (len: number, id: number, set: string): string => {
  if (id >= set.length ** 2) throw new Error(`mask number ${id} does not fit an alphabet of ${set.length} (capacity ${set.length ** 2}): masks would repeat`);
  const a = set[id % set.length]!, b = set[Math.floor(id / set.length) % set.length]!;
  return Array.from({ length: len }, (_, i) => (i % 2 === 0 ? a : b)).join('');
};
const TOKEN = /(fib[tbd]\d*1)([a-z0-9]{40,})|(ck[tb]1)([a-z0-9]{40,})|(Qm|12D3Koo)([1-9A-HJ-NP-Za-km-z]{44})|\b(0x)?([0-9a-fA-F]{16,})\b/g;
const ADDR = /\/ip4\/(\d{1,3}(?:\.\d{1,3}){3})\/(tcp|udp)\/(\d{1,5})|\/ip6\/([0-9a-fA-F:.]+)|\/(dns4|dns6|dns)\/([^/\s"]+)|(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})\b|\[([0-9a-fA-F:.]+)\]:(\d{1,5})/g;
const MASKED_IP4 = /^203\.0\.113\.(\d{1,3})$/, MASKED_IP6 = /^2001:db8::([0-9a-f]+)$/i, MASKED_DNS = /^host(\d+)\.invalid$/;
const hexSet = (body: string) => (body === body.toUpperCase() && /[A-F]/.test(body) ? HEX_UPPER : HEX_LOWER);
const isKeyPrefix = (hex: string) => hex.length === 66 && /^0[23]/.test(hex); // a compressed node public key keeps its first byte

export interface Masker {
  mask(v: unknown): unknown;
  maskString(s: string): string;
  /** Network addresses only (to fix files that are already masked otherwise). */
  maskAddresses(v: unknown): unknown;
}

/** The numbers that the already masked `values` use, and the highest host number: [token, address]. */
export function usedNumbers(values: unknown[]): [number, number] {
  let token = -1, host = 0;
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(TOKEN)) {
        const [, h1, b1, h2, b2, h3, b3, h4, b4] = m;
        const decode = (body: string | undefined, sets: string[]) => {
          if (!body || body.length < 2) return;
          for (const set of sets) {
            const id = set.indexOf(body[0]!) + set.length * set.indexOf(body[1]!);
            if (set.indexOf(body[0]!) >= 0 && set.indexOf(body[1]!) >= 0 && body === fill(body.length, id, set)) token = Math.max(token, id);
          }
        };
        if (h1 !== undefined) decode(b1, [BECH]);
        else if (h2 !== undefined) decode(b2, [BECH]);
        else if (h3 !== undefined) decode(b3, [B58]);
        else if (b4 !== undefined) decode(isKeyPrefix(b4) && h4 === undefined ? b4.slice(2) : b4, [hexSet(b4), HEX_LOWER, HEX_UPPER]);
      }
      for (const m of v.matchAll(ADDR)) {
        const h = m[1] ?? m[4] ?? m[6] ?? m[7] ?? m[9] ?? '';
        const n = MASKED_IP4.exec(h)?.[1] ?? MASKED_IP6.exec(h)?.[1] ?? MASKED_DNS.exec(h)?.[1];
        if (n !== undefined) host = Math.max(host, Number(n));
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object' && v !== null) Object.values(v).forEach(walk);
  };
  values.forEach(walk);
  return [token, host];
}

/** `existing`: the committed fixtures (parsed JSON); numbering continues after them. `keepIps`: public bootnode IPs that stay as they are. */
export function createMasker(o: { existing?: unknown[]; keepIps?: Iterable<string> } = {}): Masker {
  const [maxToken, maxHost] = usedNumbers(o.existing ?? []);
  const seen = new Map<string, number>();
  const hosts = new Map<string, number>();
  const keep = new Set(o.keepIps ?? []);
  let next = maxToken + 1, nextHost = maxHost + 1;
  const hostNo = (h: string) => { if (!hosts.has(h)) hosts.set(h, nextHost++); return hosts.get(h)!; };
  const loopback = (h: string) => /^127\./.test(h) || h === '::1';

  const ip4 = (h: string) => {
    const n = hostNo(h);
    if (n > 255) throw new Error(`address number ${n} does not fit 203.0.113.0/24: masks would repeat`);
    return `203.0.113.${n}`;
  };
  const maskAddr = (s: string) => s.replace(ADDR, (m, a4, proto, _p, a6, dns, host, b4, _bp, c6) => {
    if (a4 !== undefined || b4 !== undefined) {
      const ip = (a4 ?? b4) as string;
      if (loopback(ip) || keep.has(ip) || MASKED_IP4.test(ip)) return m;
      return a4 !== undefined ? `/ip4/${ip4(ip)}/${proto}/8228` : `${ip4(ip)}:8228`;
    }
    if (a6 !== undefined || c6 !== undefined) {
      const ip = (a6 ?? c6) as string;
      if (loopback(ip) || MASKED_IP6.test(ip)) return m;
      const masked = `2001:db8::${hostNo(ip).toString(16)}`;
      return a6 !== undefined ? `/ip6/${masked}` : `[${masked}]:8228`;
    }
    return MASKED_DNS.test(host) ? m : `/${dns}/host${hostNo(host)}.invalid`;
  });
  const maskString = (s: string): string => maskAddr(s).replace(TOKEN, (m, h1, b1, h2, b2, h3, b3, h4, b4) => {
    const key = m.toLowerCase().replace(/^0x/, '');
    if (!seen.has(key)) seen.set(key, next++);
    const id = seen.get(key)!;
    if (h1 !== undefined) return h1 + fill(b1.length, id, BECH);
    if (h2 !== undefined) return h2 + fill(b2.length, id, BECH);
    if (h3 !== undefined) return h3 + fill(b3.length, id, B58);
    const kept = h4 === undefined && isKeyPrefix(b4) ? b4.slice(0, 2) : '';
    const body = b4.slice(kept.length);
    return (h4 ?? '') + kept + fill(body.length, id, hexSet(body));
  });
  const mask = (v: unknown): unknown => {
    if (typeof v === 'string') return maskString(v);
    if (Array.isArray(v)) return v.map(mask);
    if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x)]));
    return v;
  };
  const maskAddresses = (v: unknown): unknown => {
    if (typeof v === 'string') return maskAddr(v);
    if (Array.isArray(v)) return v.map(maskAddresses);
    if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskAddresses(x)]));
    return v;
  };
  return { mask, maskString, maskAddresses };
}
