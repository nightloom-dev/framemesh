// Prints the testnet (`ckt1...`) address of a Fiber node's funding lock: `node packages/fnn/scripts/funding-address.ts <rpc url>`.
// One read-only `node_info` call; no key is read. Send testnet CKB to this address to fund the node.
import { createRpc } from '../src/index.ts';
import { readNode } from './guard.ts';
import { fullAddress } from './address.ts';

const url = process.argv[2];
if (!url) {
  console.error('usage: funding-address.ts <node rpc url>');
  process.exit(1);
}
try {
  console.log(fullAddress(readNode(await createRpc(url)('node_info', [])).lock, 'ckt'));
} catch (e) {
  console.error(`funding-address: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
