// Pays the Artist's channel back from the workers through the Hub when its balance is low (SPEC §10.2).
// Run from the repository root: `npm run rebalance [-- --force] [--dry-run]`. Run it when no job is live.
// Exit code 1 and one line on stderr on any failure; 0 when no payment failed. Prints roles and amounts only.
import { parseArgs } from 'node:util';
import type { NodeRole } from '@framemesh/protocol';
import { RebalanceError, createFnn, parseRebalanceEnv, rebalance, safeNodeText } from '../src/index.ts';
import type { Fnn } from '../src/index.ts';

async function main(): Promise<number> {
  let flags;
  try {
    flags = parseArgs({ options: { force: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false } } }).values;
  } catch {
    throw new RebalanceError('usage: npm run rebalance [-- --force] [--dry-run]'); // a typo of --dry-run must never pay
  }
  const { urls, minBalance, hubFeePpm } = parseRebalanceEnv(process.env);
  const nodes = Object.fromEntries(Object.entries(urls).map(([r, u]) => [r, createFnn(u)])) as Record<NodeRole, Fnn>;
  const r = await rebalance({ nodes, minBalance, hubFeePpm, force: flags.force, dryRun: flags['dry-run'] });
  console.log(`artist ${r.artist_before} -> ${r.artist_after ?? 'unknown'} shannons, ${r.needed ? 'below the threshold or forced' : 'no rebalance needed'}`);
  for (const w of r.workers) console.log(`${w.role}\t${w.outcome}\tamount ${w.amount}\tfee ${w.fee}${w.reason ? `\t${w.reason}` : ''}`);
  return r.workers.some((w) => w.outcome === 'failed') ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (e: unknown) => {
  // A node's error text can carry a hash or an id: our own messages are printed as they are, other errors by safeNodeText.
  console.error(`rebalance: ${e instanceof RebalanceError ? e.message : safeNodeText(e)}`);
  process.exitCode = 1;
});
