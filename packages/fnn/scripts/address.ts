// CKB full address (RFC 21: bech32m, payload 0x00 | code_hash | hash_type | args) of a lock script.
// A fnn node reports its funding lock in node_info (default_funding_lock_script); this turns it into the `ckt1...`
// address the operator sends testnet coins to.
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const HASH_TYPE = { data: 0x00, type: 0x01, data1: 0x02, data2: 0x04 } as const;

function polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]!;
  }
  return chk >>> 0;
}

/** bech32m (BIP 350) without the 90 character limit, as CKB uses it. */
export function bech32m(hrp: string, bytes: Uint8Array): string {
  const words: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) words.push((acc >>> (bits -= 5)) & 31);
    acc &= (1 << bits) - 1;
  }
  if (bits) words.push((acc << (5 - bits)) & 31);
  const hrpExp = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat(0, [...hrp].map((c) => c.charCodeAt(0) & 31));
  const mod = polymod([...hrpExp, ...words, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3;
  const check = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...check].map((w) => CHARSET[w]).join('')}`;
}

const hex = (s: string, what: string, len?: number): Uint8Array => {
  if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(s) || (len !== undefined && s.length !== 2 + len * 2)) throw new Error(`address: bad ${what}`);
  return Uint8Array.from(Buffer.from(s.slice(2), 'hex'));
};

export function fullAddress(lock: { code_hash: string; hash_type: string; args: string }, hrp: 'ckt' | 'ckb'): string {
  const type = (HASH_TYPE as Record<string, number | undefined>)[lock.hash_type];
  if (type === undefined) throw new Error('address: unknown hash_type');
  const args = hex(lock.args, 'args');
  return bech32m(hrp, Uint8Array.from([0x00, ...hex(lock.code_hash, 'code_hash', 32), type, ...args]));
}
