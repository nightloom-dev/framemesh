// One Stake Cell per worker on CKB Pudge: `node apps/coordinator/scripts/register-workers.ts`, or `npm run register-workers`
// (scripts/register-workers.ts forwards here). The logic lives next to the L1
// code it shares with the coordinator: ../src/l1/. Run only on the stand, see docs/modules/coordinator-l1-impl.md.
import { main } from '../src/l1/register-cli.ts';

try {
  await main();
  process.exit(0); // the HTTP client keeps no sockets, but do not wait for any timer
} catch (err) {
  console.error(`register-workers: ${err instanceof Error ? err.message : 'failed'}`);
  process.exit(1);
}
