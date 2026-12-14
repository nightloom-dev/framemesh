import { describe, expect, test } from 'vitest';
import { bech32m, fullAddress } from '../scripts/address.ts';

describe('address', () => {
  test('bech32m: BIP 350 test vector (empty data)', () => {
    expect(bech32m('a', new Uint8Array())).toBe('a1lqfn3a');
  });
  test('full address: RFC 21 mainnet example (secp256k1_blake160, type)', () => {
    const lock = { code_hash: '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8', hash_type: 'type', args: '0xb39bbc0b3673c7d36450bc14cfcdad2d559c6c64' };
    expect(fullAddress(lock, 'ckb')).toBe('ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqdnnw7qkdnnclfkg59uzn8umtfd2kwxceqxwquc4');
    expect(fullAddress(lock, 'ckt')).toMatch(/^ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqdnnw7qkdnnclfkg59uzn8umtfd2kwxceq/);
  });
  test('rejects an unknown hash_type and bad hex', () => {
    expect(() => fullAddress({ code_hash: '0x' + '00'.repeat(32), hash_type: 'x', args: '0x' }, 'ckt')).toThrow();
    expect(() => fullAddress({ code_hash: '0x00', hash_type: 'type', args: '0x' }, 'ckt')).toThrow();
  });
});
