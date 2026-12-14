// The artist's payment agent: the real `Payments` port of the job engine on top of the Artist node
// (SPEC 4.4 and 4.5, docs/modules/coordinator-payments.md). It talks only through the typed `Fnn` client.
import { FnnDuplicateAttrError, FnnRangeError, FnnRpcError, paidPreimage, readNodeId } from '@framemesh/fnn';
import type { Fnn, Payment } from '@framemesh/fnn';
import { encodeAad, fromBase64, invoiceDescription, verifyFrame } from '@framemesh/protocol';
import type { FrameRefs, Hex, Shannons, Thresholds, WorkerId } from '@framemesh/protocol';
import type { Attempt, AttemptDraft, PayOutcome, Payments } from './core.ts';

/** Encrypted frames (`ct‖tag`) by attempt; the HTTP task implements it. Missing blob = `undefined`. */
export interface BlobStore {
  /** `undefined` = no blob stored for this attempt; a store failure must throw (it is not "no blob") */
  get(job_id: string, k: number, payment_hash: Hex): Promise<Uint8Array | undefined>;
}
/** The frame's references (tile position, reference image, tile); the references task implements it. */
export interface FrameReferences {
  get(job_id: string, k: number): Promise<FrameRefs>;
}

export interface PaymentAgentOptions {
  /** the Artist node */
  fnn: Fnn;
  /** node id of each worker's Fiber node: the payee an invoice must name. Validated at creation. */
  workerNodes: Record<WorkerId, Hex>;
  blobs: BlobStore;
  refs: FrameReferences;
  /** SPEC MAX_FEE_SHANNONS: the most a single payment may cost in fees (absolute limit) */
  maxFeeShannons: Shannons;
  /** the default frame price, when known: creation throws if it cannot be paid under `maxFeeShannons` */
  price?: Shannons;
  /** invoice currency of the network; default `Fibt` (Pudge) */
  currency?: 'Fibb' | 'Fibt' | 'Fibd';
  /** SPEC is silent: default 500 ms between `get_payment` polls, a warning in the log after 30 s (never an outcome) */
  pollIntervalMs?: number;
  warnAfterMs?: number;
  /** cap of the backoff while the node does not answer; default 5 s */
  maxBackoffMs?: number;
  thresholds?: Thresholds;
  now?: () => number;
  /** never receives a key; only job, frame, payment hash and reasons */
  log?: (msg: string) => void;
}

/** Hub fee is 5 % (SPEC 2.3), the node's rate is per thousand, its default 5 would refuse every payment. */
export const MIN_FEE_RATE_PER_MILLE = 50;
/** An invoice that expires sooner could make every payment fail with nobody at fault (assumption, SPEC is silent). */
export const MIN_INVOICE_EXPIRY_S = 600;
/** JSON-RPC code the node uses for a call that ran and failed (invalid invoice, unknown payment, ...) */
export const RPC_EXECUTION_FAILED = -32000;
/** An invoice string longer than this is refused before the node is asked (real ones are about 350). */
export const MAX_INVOICE_CHARS = 2048;
/** An invoice created this far in the future (by our clock) is refused. */
export const MAX_INVOICE_FUTURE_S = 300;
/** After a send error, absence of the session counts only when the node keeps saying so for this long. */
export const SEND_GRACE_MS = 30_000;
/** At most one "node cannot be asked" line per payment per this many ms. */
const WARN_EVERY_MS = 60_000;
const WORKERS: WorkerId[] = ['w1', 'w2', 'w3'];

/** Can a frame of this price (errs on the safe side only within 19 of 2^53, where price + 19 loses precision)  be paid through the 5 % hub under the fee maximum? (max >= ceil(price / 20)) */
export const canPayPrice = (price: Shannons, maxFeeShannons: Shannons): boolean =>
  Number.isSafeInteger(price) && price > 0 && maxFeeShannons >= Math.floor((price + 19) / 20);

/**
 * The two fee limits sent with every payment. The node pays at most min(max_fee_amount, ceil(price × rate / 1000)).
 * The absolute limit is the SPEC constant; the rate is the smallest per-mille that never lowers it
 * (ceil(maxFee × 1000 / price)), at least 50. So the absolute constant is the only limit that can bind.
 */
export function feeLimits(price: Shannons, maxFeeShannons: Shannons) {
  return {
    max_fee_amount: maxFeeShannons,
    max_fee_rate: Math.max(MIN_FEE_RATE_PER_MILLE, Math.ceil((maxFeeShannons * 1000) / price)),
  };
}

/** a timer that a signal can end: rejects with the signal's reason */
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal.aborted) return rej(signal.reason);
    const t = setTimeout(() => (signal.removeEventListener('abort', onAbort), res()), ms);
    const onAbort = () => (clearTimeout(t), rej(signal.reason));
    signal.addEventListener('abort', onAbort, { once: true });
  });

/** per-payment memory of what the node has told us */
interface Watch {
  /** the node has shown a session for this hash: "not found" is never an outcome again */
  seen: boolean;
  /** when the node first said "no session" in an unbroken run of answers */
  absentSince: number | null;
  lastWarn: number;
}

export type PaymentAgent = Payments & {
  /** ends every waiting loop; pending `pay` calls reject with an AbortError */
  close(): void;
};

export function createPaymentAgent(o: PaymentAgentOptions): PaymentAgent {
  if (!Number.isSafeInteger(o.maxFeeShannons) || o.maxFeeShannons < 1) throw new Error('maxFeeShannons must be a positive integer');
  if (o.price !== undefined && !canPayPrice(o.price, o.maxFeeShannons)) throw new Error('maxFeeShannons is below the 5 % hub fee of the frame price');
  const { fnn } = o;
  const currency = o.currency ?? 'Fibt';
  const pollMs = o.pollIntervalMs ?? 500;
  const warnMs = o.warnAfterMs ?? 30_000;
  const maxBackoff = o.maxBackoffMs ?? 5_000;
  const now = o.now ?? Date.now;
  const log = (m: string) => o.log?.(m);
  const closed = new AbortController();
  const abort = new Error('payment agent closed');
  abort.name = 'AbortError';
  const nap = (ms: number) => sleep(ms, closed.signal);
  // a missing or repeated worker node is a configuration error, not a worker's fault
  const nodes = new Map<WorkerId, string>();
  for (const w of WORKERS) {
    const id = readNodeId(o.workerNodes[w], `workerNodes.${w}`);
    if ([...nodes.values()].includes(id)) throw new Error(`workerNodes: ${w} repeats another worker's node id`);
    nodes.set(w, id);
  }
  /** every payment hash accepted so far, this run only (the node is asked too, see check) */
  const seen = new Set<string>();
  /** hashes for which `send_payment` was attempted (this run): their first lookup may not throw, see `pay` */
  const sentHashes = new Set<string>();

  /** the invoice's own fault: a JSON-RPC execution failure, or a number the worker made too big for us */
  const isInvoiceFault = (e: unknown) => (e instanceof FnnRpcError && e.code === RPC_EXECUTION_FAILED) || e instanceof FnnRangeError || e instanceof FnnDuplicateAttrError;
  const noSession = (e: unknown) => e instanceof FnnRpcError && e.code === RPC_EXECUTION_FAILED;

  /** the node's session for this hash, null when the node answers that there is none; any other error throws */
  const session = (h: Hex): Promise<Payment | null> =>
    fnn.get_payment(h).catch((e: unknown) => {
      if (noSession(e)) return null;
      throw e;
    });

  async function check(d: AttemptDraft): Promise<{ ok: true; payment_hash: Hex } | { ok: false }> {
    const where = `job ${d.job_id} frame ${d.k} worker ${d.worker}`;
    const refuse = (why: string) => {
      log(`${where}: invoice refused: ${why}`);
      return { ok: false } as const;
    };
    if (d.invoice.length > MAX_INVOICE_CHARS) return refuse('invoice string too long');
    // R-19: the ciphertext is bound to this job, this frame and this worker's node; nothing is parsed or paid otherwise
    const node = nodes.get(d.worker);
    if (node === undefined || d.aad !== encodeAad(d.job_id, d.k, node)) return refuse('aad is not <job_id>:<k>:<worker node id>');
    let inv;
    try {
      inv = await fnn.parse_invoice(d.invoice);
    } catch (e) {
      if (isInvoiceFault(e)) return refuse('node cannot parse it');
      throw e;
    }
    if (!inv.signed) return refuse('invoice is not signed');
    if (inv.has_udt_script) return refuse('UDT invoice'); // the node would refuse the route, with nobody to blame
    if (inv.amount !== d.price) return refuse('amount is not the frame price');
    if (inv.payee_node_id === null) return refuse('no payee key');
    if (readNodeId(inv.payee_node_id, 'payee') !== nodes.get(d.worker)) return refuse('payee is not the assigned worker');
    if (inv.hash_algorithm !== 'sha256') return refuse('hash algorithm is not sha256');
    if (inv.description !== invoiceDescription(d.job_id, d.k)) return refuse('description is not <job_id>:<k>');
    if (inv.currency !== currency) return refuse('wrong currency');
    const at = now();
    if (inv.created_at_ms - at > MAX_INVOICE_FUTURE_S * 1000) return refuse('created in the future');
    if (inv.expiry_seconds !== null && inv.created_at_ms + inv.expiry_seconds * 1000 - at < MIN_INVOICE_EXPIRY_S * 1000) {
      return refuse('expires too soon');
    }
    // no await between the lookup and the insert: two concurrent checks of one invoice cannot both pass
    if (seen.has(inv.payment_hash)) return refuse('payment hash seen before');
    seen.add(inv.payment_hash);
    // `pay` adopts a session of its hash; that is safe only if a hash never belongs to two frames, so a hash
    // the node already holds a session for (an earlier run) is refused here
    if (await session(inv.payment_hash)) return refuse('node already holds a payment for this hash');
    return { ok: true, payment_hash: inv.payment_hash };
  }

  /**
   * Ask the node for the session of `h` until it gives an answer that may count. Errors of the node are never an
   * answer (rate-limited warning, capped backoff). "No session" (-32000) is an answer only with `grace` and only
   * if the node has never shown a session and keeps saying so for SEND_GRACE_MS: the node starts a payment and
   * answers before it stores the session. `stale`: an old Failed session of an earlier attempt is absence too.
   * Returns null for confirmed absence.
   */
  async function watch(h: Hex, st: Watch, where: string, grace: boolean, stale: number | null = null): Promise<Payment | null> {
    for (let n = 0; ; n++) {
      closed.signal.throwIfAborted();
      const backoff = Math.min(maxBackoff, pollMs * 2 ** Math.min(n, 20));
      let wait: number;
      try {
        const r = await session(h);
        const old = r !== null && stale !== null && r.status === 'Failed' && r.last_updated_at === stale;
        if (r && !old) {
          st.seen = true;
          st.absentSince = null;
          return r;
        }
        if (st.seen || !grace) {
          st.absentSince = null;
          wait = backoff;
        } else {
          st.absentSince ??= now();
          const left = st.absentSince + SEND_GRACE_MS - now();
          if (left <= 0) return null;
          wait = Math.min(backoff, left);
        }
      } catch (e) {
        // absentSince is kept: an error says nothing about the session, so it must not restart the grace period
        if (now() - st.lastWarn >= WARN_EVERY_MS) {
          st.lastWarn = now();
          log(`${where}: the node cannot be asked about the payment (${e instanceof Error ? e.name : 'error'}), retrying`);
        }
        wait = backoff;
      }
      await nap(wait);
    }
  }

  /**
   * ONE attempt. Once a payment may have been sent this returns only when the node reports the session final
   * (Success with its preimage, or Failed), or, after a send error, never showed a session for SEND_GRACE_MS;
   * a payment cannot be withdrawn, so giving up would leave it running. Throws only before anything was sent
   * (our node unreachable), on Success without a preimage, and when the agent is closed.
   */
  async function pay(a: Attempt): Promise<PayOutcome> {
    closed.signal.throwIfAborted();
    const h = a.payment_hash;
    const where = `job ${a.job_id} frame ${a.k} ${h.slice(0, 18)}`;
    const t0 = now();
    const st: Watch = { seen: false, absentSince: null, lastWarn: -Infinity };
    // Inside one run a retry of this attempt adopts the session that is still running (the node refuses a second
    // one) or already succeeded; a Failed session is paid again. (Adopting an old Success is safe only because
    // `check` refuses a hash the node already holds, so a hash never belongs to two frames.)
    let p: Payment | null;
    try {
      p = await session(h);
    } catch (e) {
      // a send for this hash was attempted before (an earlier call): it may still land, so an error here is not
      // ours to throw; ask under the waiting rules, and re-send only on concluded absence (same invoice, same hash)
      if (!sentHashes.has(h)) throw e;
      p = await watch(h, st, where, true);
      st.absentSince = null;
    }
    if (p) st.seen = true;
    if (!p || p.status === 'Failed') {
      const stale = p ? p.last_updated_at : null;
      sentHashes.add(h);
      try {
        p = await fnn.send_payment({ invoice: a.invoice, ...feeLimits(a.price, o.maxFeeShannons) });
        st.seen = true;
      } catch (e) {
        log(`${where}: send_payment error, asking the node: ${e instanceof Error ? e.name : 'unknown'}`);
        // an error answer or a lost reply says nothing about the session: the node may still be starting it
        st.seen = false;
        const r = await watch(h, st, where, true, stale);
        if (!r) return { ok: false, reason: 'send_payment refused' };
        p = r;
      }
    }
    let warned = false;
    for (;;) {
      if (p.status === 'Success') return { ok: true, preimage: paidPreimage(p), fee: p.fee, payment_ms: now() - t0 };
      if (p.status === 'Failed') {
        log(`${where}: payment failed: ${p.failed_error ?? 'no reason'}`);
        return { ok: false, reason: 'payment failed' };
      }
      if (!warned && now() - t0 >= warnMs) {
        warned = true;
        log(`${where}: payment still ${p.status} after ${warnMs} ms, waiting for the node`);
      }
      await nap(pollMs);
      p = (await watch(h, st, where, false))!; // a session was seen: absence never returns
    }
  }

  async function verify(a: Attempt, preimage: Hex) {
    const [ct, refs] = await Promise.all([o.blobs.get(a.job_id, a.k, a.payment_hash), o.refs.get(a.job_id, a.k)]);
    return verifyFrame({
      ct: ct ?? new Uint8Array(), // no blob: the contract answers (GCM_AUTH_FAIL), the worker took the money
      nonce: a.nonce,
      aad: a.aad,
      payment_hash: a.payment_hash,
      preimage,
      ref_png: fromBase64(refs.ref_png),
      tile_png: fromBase64(refs.tile_png),
      x: refs.x,
      y: refs.y,
      ...(o.thresholds ? { thresholds: o.thresholds } : {}),
    });
  }

  return { check, pay, verify, close: () => closed.abort(abort) };
}
