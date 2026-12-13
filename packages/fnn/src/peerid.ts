import { createHash } from 'node:crypto';
import type { Hex } from '@framemesh/protocol';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = '';
  for (; n > 0n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
  for (const b of bytes) { if (b !== 0) break; out = `1${out}`; }
  return out;
}

/**
 * The libp2p-style peer id of a node, the last part of `/ip4/<ip>/tcp/<port>/p2p/<PeerId>`: base58 of the multihash
 * (`0x12 0x20` + SHA-256) of the compressed public key. `node_info` does not carry it (addresses are empty);
 * checked against every (pubkey, peer id) pair of the live `list_peers` of three running nodes (12 of 12).
 */
export function peerIdOf(nodeId: Hex | string): string {
  const hex = nodeId.replace(/^0x/, '');
  if (!/^[0-9a-f]{66}$/i.test(hex)) throw new RangeError('node id is not a compressed public key');
  return base58(Buffer.concat([Buffer.from([0x12, 0x20]), createHash('sha256').update(Buffer.from(hex, 'hex')).digest()]));
}
