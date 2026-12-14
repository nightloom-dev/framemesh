import type { Hex } from '@framemesh/protocol';
import { FnnDuplicateAttrError, FnnShapeError } from './errors.ts';
import {
  opt, pubkeyOnWire, readArr, readBool, readHash, readHex, readNodeId, readObj, readSafeInt, readStr,
  writeQuantity,
} from './hex.ts';
import type {
  AcceptChannelReq, Channel, ConnectPeerReq, Currency, HashAlgorithm, Invoice, ListChannelsReq, NewInvoiceReq,
  FnnMethod, NodeInfo, OpenChannelReq, Payment, PaymentStatus, Peer, SendPaymentReq, UpdateChannelReq, WireAcceptChannel,
  WireConnectPeer, WireListChannels, WireNewInvoice, WireOpenChannel, WireSendPayment, WireUpdateChannel,
} from './types.ts';

// ---------- requests: typed -> wire ----------
const q = writeQuantity;
const defined = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export const encodeConnectPeer = (r: ConnectPeerReq): WireConnectPeer =>
  defined({ address: r.address, pubkey: r.node_id && pubkeyOnWire(r.node_id), save: r.save });

export const encodeOpenChannel = (r: OpenChannelReq): WireOpenChannel =>
  defined({
    pubkey: pubkeyOnWire(r.node_id),
    funding_amount: q(r.funding_amount, 'funding_amount'),
    public: r.public,
    tlc_expiry_delta: r.tlc_expiry_delta === undefined ? undefined : q(r.tlc_expiry_delta, 'tlc_expiry_delta'),
    tlc_min_value: r.tlc_min_value === undefined ? undefined : q(r.tlc_min_value, 'tlc_min_value'),
    tlc_fee_proportional_millionths: r.tlc_fee_proportional_millionths === undefined
      ? undefined : q(r.tlc_fee_proportional_millionths, 'tlc_fee_proportional_millionths'),
  });

export const encodeAcceptChannel = (r: AcceptChannelReq): WireAcceptChannel =>
  defined({
    temporary_channel_id: readHash(r.temporary_channel_id, 'temporary_channel_id'),
    funding_amount: q(r.funding_amount, 'funding_amount'),
    tlc_fee_proportional_millionths: r.tlc_fee_proportional_millionths === undefined
      ? undefined : q(r.tlc_fee_proportional_millionths, 'tlc_fee_proportional_millionths'),
  });

export const encodeListChannels = (r: ListChannelsReq = {}): WireListChannels =>
  defined({ pubkey: r.node_id && pubkeyOnWire(r.node_id), include_closed: r.include_closed, only_pending: r.only_pending });

export const encodeUpdateChannel = (r: UpdateChannelReq): WireUpdateChannel =>
  defined({
    channel_id: readHash(r.channel_id, 'channel_id'),
    enabled: r.enabled,
    tlc_expiry_delta: r.tlc_expiry_delta === undefined ? undefined : q(r.tlc_expiry_delta, 'tlc_expiry_delta'),
    tlc_minimum_value: r.tlc_minimum_value === undefined ? undefined : q(r.tlc_minimum_value, 'tlc_minimum_value'),
    tlc_fee_proportional_millionths: r.tlc_fee_proportional_millionths === undefined
      ? undefined : q(r.tlc_fee_proportional_millionths, 'tlc_fee_proportional_millionths'),
  });

export const encodeNewInvoice = (r: NewInvoiceReq): WireNewInvoice =>
  defined({
    amount: q(r.amount, 'amount'),
    currency: r.currency,
    description: r.description,
    payment_preimage: r.payment_preimage === undefined ? undefined : readHash(r.payment_preimage, 'payment_preimage'),
    hash_algorithm: r.hash_algorithm,
    expiry: r.expiry_seconds === undefined ? undefined : q(r.expiry_seconds, 'expiry_seconds'),
  });

export const encodeSendPayment = (r: SendPaymentReq): WireSendPayment =>
  defined({
    invoice: r.invoice,
    max_fee_amount: q(r.max_fee_amount, 'max_fee_amount'),
    max_fee_rate: r.max_fee_rate === undefined ? undefined : q(r.max_fee_rate, 'max_fee_rate'),
    timeout: r.timeout_seconds === undefined ? undefined : q(r.timeout_seconds, 'timeout_seconds'),
  });

// ---------- responses: raw JSON -> typed (hand-written checks, throw FnnShapeError / FnnRangeError) ----------
export function decodeNodeInfo(raw: unknown): NodeInfo {
  const o = readObj(raw, 'node_info');
  return {
    version: readStr(o.version, 'node_info.version'),
    node_id: readNodeId(o.pubkey, 'node_info.pubkey'),
    addresses: readArr(o.addresses, 'node_info.addresses').map((a, i) => readStr(a, `node_info.addresses[${i}]`)),
    chain_hash: readHash(o.chain_hash, 'node_info.chain_hash'),
    tlc_fee_proportional_millionths: readSafeInt(o.tlc_fee_proportional_millionths, 'node_info.tlc_fee_proportional_millionths'),
    channel_count: readSafeInt(o.channel_count, 'node_info.channel_count'),
    peers_count: readSafeInt(o.peers_count, 'node_info.peers_count'),
  };
}

export function decodeListPeers(raw: unknown): Peer[] {
  return readArr(readObj(raw, 'list_peers').peers, 'list_peers.peers').map((p, i) => {
    const o = readObj(p, `list_peers.peers[${i}]`);
    return { node_id: readNodeId(o.pubkey, `peers[${i}].pubkey`), address: readStr(o.address, `peers[${i}].address`) };
  });
}

export function decodeChannel(raw: unknown, path = 'channel'): Channel {
  const o = readObj(raw, path);
  const outpoint = opt(o.channel_outpoint, (v) => readHex(v, `${path}.channel_outpoint`, 36));
  const state = readObj(o.state, `${path}.state`);
  return {
    channel_id: readHash(o.channel_id, `${path}.channel_id`),
    peer_node_id: readNodeId(o.pubkey, `${path}.pubkey`),
    is_public: readBool(o.is_public, `${path}.is_public`),
    enabled: readBool(o.enabled, `${path}.enabled`),
    channel_outpoint: outpoint,
    funding_tx: outpoint && (`0x${outpoint.slice(2, 66)}` as Hex),
    state: readStr(state.state_name, `${path}.state.state_name`),
    local_balance: readSafeInt(o.local_balance, `${path}.local_balance`),
    remote_balance: readSafeInt(o.remote_balance, `${path}.remote_balance`),
    offered_tlc_balance: readSafeInt(o.offered_tlc_balance, `${path}.offered_tlc_balance`),
    received_tlc_balance: readSafeInt(o.received_tlc_balance, `${path}.received_tlc_balance`),
    tlc_fee_proportional_millionths: readSafeInt(o.tlc_fee_proportional_millionths, `${path}.tlc_fee_proportional_millionths`),
  };
}

export const decodeListChannels = (raw: unknown): Channel[] =>
  readArr(readObj(raw, 'list_channels').channels, 'list_channels.channels').map((c, i) => decodeChannel(c, `channels[${i}]`));

export const decodeOpenChannel = (raw: unknown): { temporary_channel_id: Hex } =>
  ({ temporary_channel_id: readHash(readObj(raw, 'open_channel').temporary_channel_id, 'open_channel.temporary_channel_id') });

export const decodeAcceptChannel = (raw: unknown): { channel_id: Hex } =>
  ({ channel_id: readHash(readObj(raw, 'accept_channel').channel_id, 'accept_channel.channel_id') });

/** every attribute kind the node's builder forbids to repeat (invoice_impl.rs check_attrs_valid): a repeat makes the invoice ambiguous */
const SINGLE_ATTRS: readonly string[] = [
  'final_htlc_timeout', 'final_htlc_minimum_expiry_delta', 'expiry_time', 'description', 'fallback_addr',
  'udt_script', 'payee_public_key', 'hash_algorithm', 'feature', 'payment_secret',
];
const CURRENCIES: readonly string[] = ['Fibb', 'Fibt', 'Fibd'];

/** `raw` is a `CkbInvoice` (the `invoice` field of new_invoice / parse_invoice answers). */
export function decodeInvoice(raw: unknown, invoice_address: string): Invoice {
  const o = readObj(raw, 'invoice');
  const currency = readStr(o.currency, 'invoice.currency');
  if (!CURRENCIES.includes(currency)) throw new FnnShapeError('invoice.currency: unknown currency');
  const data = readObj(o.data, 'invoice.data');
  const attrs: Record<string, unknown> = {};
  for (const [i, a] of readArr(data.attrs, 'invoice.data.attrs').entries()) {
    const one = readObj(a, `invoice.data.attrs[${i}]`);
    for (const k of Object.keys(one)) {
      if (k in attrs && SINGLE_ATTRS.includes(k)) throw new FnnDuplicateAttrError(`invoice attribute ${k} appears twice`);
      attrs[k] = one[k];
    }
  }
  const algo = opt(attrs.hash_algorithm, (v) => readStr(v, 'attr.hash_algorithm')) ?? 'ckb_hash';
  if (algo !== 'ckb_hash' && algo !== 'sha256') throw new FnnShapeError('attr.hash_algorithm: unknown algorithm');
  return {
    invoice_address,
    payment_hash: readHash(data.payment_hash, 'invoice.data.payment_hash'),
    amount: opt(o.amount, (v) => readSafeInt(v, 'invoice.amount')),
    currency: currency as Currency,
    description: opt(attrs.description, (v) => readStr(v, 'attr.description')),
    hash_algorithm: algo as HashAlgorithm,
    payee_node_id: opt(attrs.payee_public_key, (v) => readNodeId(v, 'attr.payee_public_key')),
    expiry_seconds: opt(attrs.expiry_time, (v) => readSafeInt(v, 'attr.expiry_time')),
    created_at_ms: readSafeInt(data.timestamp, 'invoice.data.timestamp'),
    has_udt_script: 'udt_script' in attrs,
    signed: o.signature !== undefined && o.signature !== null,
  };
}

export function decodeNewInvoice(raw: unknown): Invoice {
  const o = readObj(raw, 'new_invoice');
  return decodeInvoice(o.invoice, readStr(o.invoice_address, 'new_invoice.invoice_address'));
}

/** The parse answer has no address; the caller passes the string it parsed. */
export const decodeParseInvoice = (raw: unknown, invoice_address: string): Invoice =>
  decodeInvoice(readObj(raw, 'parse_invoice').invoice, invoice_address);

const STATUSES: readonly string[] = ['Created', 'Inflight', 'Success', 'Failed'];

/** Answer of `send_payment` and `get_payment` (same shape). */
export function decodePayment(raw: unknown): Payment {
  const o = readObj(raw, 'payment');
  const status = readStr(o.status, 'payment.status');
  if (!STATUSES.includes(status)) throw new FnnShapeError('payment.status: unknown status');
  return {
    payment_hash: readHash(o.payment_hash, 'payment.payment_hash'),
    status: status as PaymentStatus,
    preimage: opt(o.payment_preimage, (v) => readHash(v, 'payment.payment_preimage')),
    fee: readSafeInt(o.fee, 'payment.fee'),
    failed_error: opt(o.failed_error, (v) => readStr(v, 'payment.failed_error')),
    created_at: readSafeInt(o.created_at, 'payment.created_at'),
    last_updated_at: readSafeInt(o.last_updated_at, 'payment.last_updated_at'),
  };
}

/** For methods whose answer is `None` on the wire. */
export const decodeNone = (): void => undefined;

/** Response checker per method, used by the client and by the fixture helper. `input` is what the call was made with. */
export type Decoder = (raw: unknown, input?: string) => unknown;
export const RESPONSE_DECODERS = {
  node_info: (raw: unknown) => decodeNodeInfo(raw),
  connect_peer: () => decodeNone(),
  list_peers: (raw: unknown) => decodeListPeers(raw),
  open_channel: (raw: unknown) => decodeOpenChannel(raw),
  accept_channel: (raw: unknown) => decodeAcceptChannel(raw),
  list_channels: (raw: unknown) => decodeListChannels(raw),
  update_channel: () => decodeNone(),
  new_invoice: (raw: unknown) => decodeNewInvoice(raw),
  parse_invoice: (raw: unknown, input = '') => decodeParseInvoice(raw, input),
  send_payment: (raw: unknown) => decodePayment(raw),
  get_payment: (raw: unknown) => decodePayment(raw),
} as const satisfies Record<FnnMethod, Decoder>;
