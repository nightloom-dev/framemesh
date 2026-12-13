import { describe, expect, it } from 'vitest';
import { peerIdOf } from './peerid.ts';

describe('peerIdOf', () => {
  // The derivation (base58 of 0x12 0x20 + SHA-256 of the compressed public key) was proved against every
  // (public key, peer id) pair of the live `list_peers` of three running nodes: 12 of 12. No real key or peer id
  // is committed; the made-up key below is low-entropy and the expected value was produced by the proved function.
  const MADE_UP_NODE_ID = `0x02${'11'.repeat(32)}` as const;
  const EXPECTED = 'QmdWHo7ejoqhoXN56bFAWQtFtewPkrUSMA64Wp9XnB4n13';

  it('derives the peer id of a made-up public key, with or without 0x', () => {
    expect(peerIdOf(MADE_UP_NODE_ID)).toBe(EXPECTED);
    expect(peerIdOf(MADE_UP_NODE_ID.slice(2))).toBe(EXPECTED);
  });
  it('has the shape of live peer ids (live/list_peers.json): Qm + 44 base58 characters', () => {
    expect(peerIdOf(`0x03${'00'.repeat(32)}`)).toMatch(/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/);
  });
  it('rejects anything but 33 bytes of hex', () => {
    expect(() => peerIdOf('0x1234')).toThrow(RangeError);
  });
});
