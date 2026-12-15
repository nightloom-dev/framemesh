import type { Hex } from '@framemesh/protocol';
import {
  encodeAcceptChannel, encodeConnectPeer, encodeListChannels, encodeNewInvoice, encodeOpenChannel,
  encodeSendPayment, encodeUpdateChannel, RESPONSE_DECODERS,
} from './codec.ts';
import {
  FnnBadBodyError, FnnHttpError, FnnNetworkError, FnnRpcError, FnnShapeError, FnnTimeoutError,
} from './errors.ts';
import { readHash } from './hex.ts';
import type { Channel, Fnn, FnnMethod, Payment, WireParams } from './types.ts';

export interface RpcOptions {
  /** Per-request limit; the request is aborted through an AbortSignal. Default 10 s. */
  timeout_ms?: number;
  /** Caller's own cancellation; aborting it rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Injected in tests; defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

export const DEFAULT_TIMEOUT_MS = 10_000;

/** Raw JSON-RPC call: no retries, no environment, URL from the caller. Resolves to the `result` field. */
export function createRpc(url: string, opts: RpcOptions = {}) {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const timeout_ms = opts.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  let nextId = 1;
  return async function rpc(method: string, params: unknown): Promise<unknown> {
    const id = nextId++;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new FnnTimeoutError(method, timeout_ms)), timeout_ms);
    const signal = opts.signal ? AbortSignal.any([ctl.signal, opts.signal]) : ctl.signal;
    try {
      let res: Response;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params: params === null ? [] : [params] }),
          signal,
        });
      } catch (e) {
        if (signal.aborted) throw signal.reason;
        throw new FnnNetworkError(`fnn ${method}: request failed (${e instanceof Error ? e.name : 'error'})`);
      }
      if (res.status !== 200) throw new FnnHttpError(res.status);
      let body: unknown;
      try {
        body = JSON.parse(await res.text());
      } catch {
        if (signal.aborted) throw signal.reason;
        throw new FnnBadBodyError(`fnn ${method}: body is not JSON`);
      }
      if (typeof body !== 'object' || body === null || (body as { id?: unknown }).id !== id) {
        throw new FnnBadBodyError(`fnn ${method}: not a JSON-RPC answer to this request`);
      }
      const b = body as { result?: unknown; error?: { code?: unknown; message?: unknown; data?: unknown } };
      if (b.error !== undefined && b.error !== null) {
        const { code, message, data } = b.error;
        throw new FnnRpcError(typeof code === 'number' ? code : 0, typeof message === 'string' ? message : '', data);
      }
      if (!('result' in b)) throw new FnnBadBodyError(`fnn ${method}: neither result nor error`);
      return b.result;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Typed client for a real `fnn` node. One function per RPC method. */
export function createFnn(url: string, opts: RpcOptions = {}): Fnn {
  const rpc = createRpc(url, opts);
  const call = <M extends FnnMethod>(method: M, params: WireParams[M]) => rpc(method, params);
  return {
    node_info: async () => RESPONSE_DECODERS.node_info(await call('node_info', null)),
    connect_peer: async (r) => {
      await call('connect_peer', encodeConnectPeer(r));
    },
    list_peers: async () => RESPONSE_DECODERS.list_peers(await call('list_peers', null)),
    open_channel: async (r) => RESPONSE_DECODERS.open_channel(await call('open_channel', encodeOpenChannel(r))),
    accept_channel: async (r) => RESPONSE_DECODERS.accept_channel(await call('accept_channel', encodeAcceptChannel(r))),
    list_channels: async (r) => RESPONSE_DECODERS.list_channels(await call('list_channels', encodeListChannels(r))),
    update_channel: async (r) => {
      await call('update_channel', encodeUpdateChannel(r));
    },
    new_invoice: async (r) => RESPONSE_DECODERS.new_invoice(await call('new_invoice', encodeNewInvoice(r))),
    parse_invoice: async (invoice) =>
      RESPONSE_DECODERS.parse_invoice(await call('parse_invoice', { invoice }), invoice),
    send_payment: async (r) => RESPONSE_DECODERS.send_payment(await call('send_payment', encodeSendPayment(r))),
    get_payment: async (h) =>
      RESPONSE_DECODERS.get_payment(await call('get_payment', { payment_hash: readHash(h, 'payment_hash') })),
  };
}

/**
 * The frame key of a paid invoice. SPEC §4.4: `payment_preimage` is optional on the wire; a `Success`
 * without it is an error. Throws on any other status. The error text never carries the key.
 */
export function paidPreimage(p: Payment): Hex {
  if (p.status !== 'Success') throw new FnnShapeError(`payment is ${p.status}, not Success`);
  if (p.preimage === null) throw new FnnShapeError('payment is Success but carries no payment_preimage');
  return p.preimage;
}

/** Live v0.10.1 prints PascalCase `state_name` (`NegotiatingFunding`; `ChannelReady` expected, to be seen in stage 2); the comparison ignores case and underscores anyway. */
export const isChannelReady = (c: Pick<Channel, 'state'>): boolean =>
  c.state.replace(/_/g, '').toLowerCase() === 'channelready';

/** A hop's `max_fee_rate` floor: the node's default 5 per mille refuses a 5 % hop (docs/modules/fnn-live.md). */
export const MIN_FEE_RATE_PER_MILLE = 50;

/**
 * The two fee limits of `send_payment`. The node pays at most min(max_fee_amount, ceil(amount × rate / 1000)); the rate is
 * the smallest per-mille that never lowers `maxFee` (at least 50), so `maxFee` is the only limit that binds.
 * Hub fee is 5 % (SPEC 2.3). The coordinator's payment agent and `rebalance` both use this one.
 */
export const feeLimits = (amount: number, maxFee: number) => ({
  max_fee_amount: maxFee,
  max_fee_rate: Math.max(MIN_FEE_RATE_PER_MILLE, Math.ceil((maxFee * 1000) / amount)),
});

/** Smallest `open_channel` funding of a live v0.10.1 node, also its reserve and its auto-accept threshold: 100 CKB (live/open_channel.json, docs/modules/fnn.md). */
export const CHANNEL_MIN_FUNDING_SHANNONS = 10_000_000_000;
