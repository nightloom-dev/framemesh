import { DEFAULT_JOB_FRAMES, WORKER_IDS } from '@framemesh/protocol';
import type { NodeRole, Shannons, WorkerId } from '@framemesh/protocol';
import { feeLimits, isChannelReady } from './client.ts';
import { FnnRpcError } from './errors.ts';
import { readEnv } from './setup.ts';
import type { Currency, Fnn, Payment } from './types.ts';

// SPEC §10.2: the Artist spends its side of the channel to the Hub; the workers pay it back W -> Hub -> Artist.
// The logic of `scripts/rebalance.ts`; it reads no environment (see `parseRebalanceEnv`). The operator runs it when no job is live.

export class RebalanceError extends Error {}

export interface RebalanceConfig {
  nodes: Record<NodeRole, Fnn>;
  /** Pay back when the Artist's `local_balance` is below this (or always, with `force`). */
  minBalance: Shannons;
  /** What the Hub takes for forwarding, per million (`HUB_FEE_PPM`). */
  hubFeePpm: number;
  /** A worker keeps at least this much in its channel to the Hub. Default 0. */
  keep?: Shannons;
  /** A payment smaller than this is skipped. Default 1 CKB. */
  minAmount?: Shannons;
  force?: boolean;
  /** Report what would be paid, pay nothing. */
  dryRun?: boolean;
  currency?: Currency;
  /** How long to wait for one payment to end; also how long "no session" may last before it counts. Default 60 s. */
  timeout_ms?: number;
  poll_ms?: number;
  invoice_expiry_seconds?: number;
  /** Injected for tests; default `Date.now` and a timer. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface WorkerRebalance {
  role: WorkerId;
  outcome: 'paid' | 'skipped' | 'failed';
  /** Paid amount; for a dry run, a skip or a failure, the amount that was planned (0 if none). */
  amount: Shannons;
  /** The node's fee when paid; the planned fee limit in a dry run; 0 otherwise. */
  fee: Shannons;
  /** Fixed wording only: no id, hash, invoice or node text. */
  reason?: string;
}

export interface RebalanceReport {
  needed: boolean;
  artist_before: Shannons;
  /** Read from the node after the payments; null when it could not be read. */
  artist_after: Shannons | null;
  workers: WorkerRebalance[];
}

export const MIN_REBALANCE_AMOUNT = 100_000_000; // 1 CKB
/** JSON-RPC code of a call that ran and failed; for `get_payment`: no session for this hash (yet). */
const RPC_EXECUTION_FAILED = -32000;

/** What the Hub takes for forwarding `amount`: ceil(amount × ppm / 10⁶), as the node charges it (live 5 % probe). Exact past 2^53. */
const hopFee = (amount: number, ppm: number): number => Number((BigInt(amount) * BigInt(ppm) + 999_999n) / 1_000_000n);

/**
 * Reads the script's configuration; every missing or bad variable is named at once. The threshold defaults, as in the
 * coordinator's health check, to the price of a whole default job (PRICE_PER_FRAME_SHANNONS × DEFAULT_JOB_FRAMES).
 */
export function parseRebalanceEnv(env: Record<string, string | undefined>): { urls: Record<NodeRole, string>; minBalance: Shannons; hubFeePpm: number } {
  const { problems, int, urls } = readEnv(env);
  const minBalance = env.ARTIST_MIN_BALANCE_SHANNONS?.trim() || !env.PRICE_PER_FRAME_SHANNONS?.trim()
    ? int('ARTIST_MIN_BALANCE_SHANNONS')
    : int('PRICE_PER_FRAME_SHANNONS') * DEFAULT_JOB_FRAMES;
  const hubFeePpm = int('HUB_FEE_PPM', 50_000);
  if (problems.length) throw new RebalanceError(`bad environment: ${problems.join('; ')}`);
  return { urls, minBalance, hubFeePpm };
}

/**
 * Returns the Artist's balance by paying it back from W1, W2, W3 in turn. One worker's failure never stops the others.
 * A payment's outcome is what `get_payment` says, never the `send_payment` answer (a lost reply says nothing); a payment
 * still running at the time limit is `failed` with a reason that says it may still complete.
 */
export async function rebalance(cfg: RebalanceConfig): Promise<RebalanceReport> {
  const { nodes, hubFeePpm } = cfg;
  const keep = cfg.keep ?? 0, minAmount = Math.max(cfg.minAmount ?? MIN_REBALANCE_AMOUNT, 1);
  const now = cfg.now ?? Date.now, sleep = cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeout = cfg.timeout_ms ?? 60_000, poll = cfg.poll_ms ?? 1000;
  for (const [name, v] of Object.entries({ minBalance: cfg.minBalance, hubFeePpm, keep, minAmount })) {
    if (!Number.isSafeInteger(v) || v < 0) throw new RebalanceError(`${name} must be a non-negative integer`);
  }

  const hubId = (await nodes.hub.node_info()).node_id;
  const readyToHub = async (role: NodeRole) => (await nodes[role].list_channels({ node_id: hubId })).filter(isChannelReady);
  const artistChannels = await readyToHub('artist');
  if (artistChannels.length !== 1) throw new RebalanceError(`artist has ${artistChannels.length} ready channels to the hub, one expected`);
  const before = artistChannels[0]!.local_balance;
  const report: RebalanceReport = { needed: cfg.force === true || before < cfg.minBalance, artist_before: before, artist_after: before, workers: [] };
  if (!report.needed) return report;

  let hubCanForward = artistChannels[0]!.remote_balance; // what the Hub can still push to the Artist
  let sent = false;
  for (const role of WORKER_IDS) {
    const row = (outcome: WorkerRebalance['outcome'], amount: Shannons, fee: Shannons, reason?: string): void => {
      report.workers.push({ role, outcome, amount, fee, ...(reason ? { reason } : {}) });
    };
    try {
      const channels = await readyToHub(role);
      if (channels.length !== 1) { row('skipped', 0, 0, `${channels.length} ready channels to the hub, one expected`); continue; }
      const spendable = Math.max(channels[0]!.local_balance - keep, 0);
      // the largest amount with amount + hopFee(amount) <= spendable; BigInt: spendable × 10⁶ passes 2^53 from 90 CKB
      const wanted = Number((BigInt(spendable) * 1_000_000n) / BigInt(1_000_000 + hubFeePpm));
      const amount = Math.min(wanted, hubCanForward);
      if (amount < minAmount) { row('skipped', 0, 0, wanted < minAmount ? 'below the minimum amount' : 'the hub cannot forward more to the artist'); continue; }
      const fee = hopFee(amount, hubFeePpm); // the Hub's fee, never the worker's whole rest: amount + fee <= spendable
      if (cfg.dryRun) { row('skipped', amount, fee, 'dry run'); continue; }

      const invoice = await nodes.artist.new_invoice({
        amount, currency: cfg.currency ?? 'Fibt', description: 'rebalance', hash_algorithm: 'sha256', expiry_seconds: cfg.invoice_expiry_seconds ?? 600,
      });
      sent = true;
      try {
        await nodes[role].send_payment({ invoice: invoice.invoice_address, ...feeLimits(amount, fee) });
      } catch { /* not an outcome: the node may have started the payment; get_payment says */ }
      const deadline = now() + timeout;
      let seen = false, absent = false;
      for (;;) {
        let p: Payment | undefined;
        try {
          p = await nodes[role].get_payment(invoice.payment_hash);
          seen = true;
        } catch (e) {
          absent = e instanceof FnnRpcError && e.code === RPC_EXECUTION_FAILED; // "no session (yet)"; anything else: cannot ask now
        }
        if (p?.status === 'Success') { row('paid', amount, p.fee); hubCanForward -= amount; break; }
        if (p?.status === 'Failed') { row('failed', amount, 0, 'payment failed'); break; }
        if (now() >= deadline) {
          if (!seen && absent) { row('failed', amount, 0, 'the node never started the payment'); break; }
          hubCanForward -= amount; // it may still complete: the Hub's side stays reserved for it
          row('failed', amount, 0, 'timeout: the payment may still complete');
          break;
        }
        await sleep(poll);
      }
    } catch (e) {
      row('failed', 0, 0, `error: ${e instanceof Error ? e.name : 'unknown'}`); // before anything was sent; the name only
    }
  }
  if (sent) report.artist_after = (await readyToHub('artist').catch(() => []))[0]?.local_balance ?? null;
  return report;
}
