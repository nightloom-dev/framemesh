// Periodic rebalance pass (SPEC 10.2): workers pay the Artist back W -> Hub -> Artist while no job is live.
// Docs: docs/modules/coordinator-network.md. Off unless `intervalMs` > 0.
import type { RebalanceReport } from '@framemesh/fnn';

export interface RebalanceTimerOptions {
  /** 0 = off */
  intervalMs: number;
  /** true while any job is not in a final status; checked once, at the start of a pass */
  busy(): boolean;
  run(): Promise<RebalanceReport>;
  log(msg: string): void;
}

/** One line per pass: roles, amounts, outcomes and the report's own fixed reasons; never an id, hash or node text. */
const line = (r: RebalanceReport) =>
  r.needed
    ? `rebalance: artist ${r.artist_before} -> ${r.artist_after ?? 'unknown'}; ${r.workers.map((w) => `${w.role} ${w.outcome} ${w.amount}${w.reason ? ` (${w.reason})` : ''}`).join(', ')}`
    : `rebalance: not needed, artist ${r.artist_before}`;

export function createRebalanceTimer(o: RebalanceTimerOptions) {
  let pass: Promise<void> | undefined; // two passes never overlap
  const tick = () => {
    if (pass || o.busy()) return;
    pass = o
      .run()
      .then((r) => o.log(line(r)), () => o.log('rebalance pass failed')) // the error text may carry node data: not logged
      .finally(() => (pass = undefined));
  };
  const timer = o.intervalMs > 0 ? setInterval(tick, o.intervalMs) : undefined;
  return {
    /** ends the timer and waits for a running pass */
    async stop() {
      clearInterval(timer);
      await pass;
    },
  };
}
