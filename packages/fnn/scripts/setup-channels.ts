// Builds the topology of SPEC §3.3 on the five running nodes and writes the network description (docs/modules/infra.md).
// Run from the repository root: `node packages/fnn/scripts/setup-channels.ts` (scripts/ is closed to the worker branch).
// Idempotent: run it again and it opens nothing. Exit code 1 and one line on stderr on any failure;
// every line is printed with hashes, ids and addresses masked (our own messages name a ready channel by its id).
import { renameSync, writeFileSync } from 'node:fs';
import { SetupError, createFnn, maskNodeText, parseSetupEnv, safeNodeText, setupChannels } from '../src/index.ts';
import type { NodeRole } from '@framemesh/protocol';

async function main(): Promise<void> {
  const { urls, config } = parseSetupEnv(process.env);
  const out = process.env.NETWORK_JSON?.trim() || 'infra/network.json';
  const nodes = Object.fromEntries(Object.entries(urls).map(([r, u]) => [r, createFnn(u)])) as Record<NodeRole, ReturnType<typeof createFnn>>;
  const net = await setupChannels({ ...config, nodes });
  writeFileSync(`${out}.tmp`, `${JSON.stringify(net, null, 2)}\n`);
  renameSync(`${out}.tmp`, out); // atomic: a reader never sees half a file
  console.log(`${out}: ${net.channels.length} channels ready`);
}

main().catch((e: unknown) => {
  console.error(`setup-channels: ${e instanceof SetupError ? maskNodeText(e.message) : safeNodeText(e)}`);
  process.exit(1);
});
