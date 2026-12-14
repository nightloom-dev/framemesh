import type { Hex, Shannons } from '@framemesh/protocol';

// ---------- wire: what goes over JSON-RPC (fnn v0.10.1, crates/fiber-json-types) ----------
// Numbers are `0x` hex quantities, Hash256 is `0x`-hex, Pubkey is hex WITHOUT `0x` (as printed by the node).

export type WireCurrency = 'Fibb' | 'Fibt' | 'Fibd';
export type HashAlgorithm = 'ckb_hash' | 'sha256';
export type PaymentStatus = 'Created' | 'Inflight' | 'Success' | 'Failed';

export interface WireConnectPeer { address?: string; pubkey?: string; save?: boolean }
export interface WireOpenChannel {
  pubkey: string;
  funding_amount: string;
  public?: boolean;
  tlc_expiry_delta?: string;
  tlc_min_value?: string;
  tlc_fee_proportional_millionths?: string;
}
export interface WireAcceptChannel {
  temporary_channel_id: string;
  funding_amount: string;
  tlc_fee_proportional_millionths?: string;
}
export interface WireListChannels { pubkey?: string; include_closed?: boolean; only_pending?: boolean }
export interface WireUpdateChannel {
  channel_id: string;
  enabled?: boolean;
  tlc_expiry_delta?: string;
  tlc_minimum_value?: string;
  tlc_fee_proportional_millionths?: string;
}
export interface WireNewInvoice {
  amount: string;
  currency: WireCurrency;
  description?: string;
  payment_preimage?: string;
  hash_algorithm?: HashAlgorithm;
  expiry?: string;
}
export interface WireParseInvoice { invoice: string }
export interface WireSendPayment { invoice: string; max_fee_amount: string; max_fee_rate?: string; timeout?: string }
export interface WireGetPayment { payment_hash: string }

/** Request params per method; `null` = the method takes none. */
export interface WireParams {
  node_info: null;
  connect_peer: WireConnectPeer;
  list_peers: null;
  open_channel: WireOpenChannel;
  accept_channel: WireAcceptChannel;
  list_channels: WireListChannels;
  update_channel: WireUpdateChannel;
  new_invoice: WireNewInvoice;
  parse_invoice: WireParseInvoice;
  send_payment: WireSendPayment;
  get_payment: WireGetPayment;
}
export type FnnMethod = keyof WireParams;
export const FNN_METHODS = [
  'node_info', 'connect_peer', 'list_peers', 'open_channel', 'accept_channel', 'list_channels',
  'update_channel', 'new_invoice', 'parse_invoice', 'send_payment', 'get_payment',
] as const satisfies readonly FnnMethod[];

// Response fields we read (the node sends more).
export interface WireNodeInfo {
  version: string; pubkey: string; addresses: string[]; chain_hash: string;
  tlc_fee_proportional_millionths: string; channel_count: string; peers_count: string;
}
export interface WirePeer { pubkey: string; address: string }
export interface WireChannel {
  channel_id: string; pubkey: string; is_public: boolean; enabled: boolean;
  channel_outpoint?: string | null;
  state: { state_name: string; state_flags?: unknown };
  local_balance: string; remote_balance: string; offered_tlc_balance: string; received_tlc_balance: string;
  tlc_fee_proportional_millionths: string;
}
/** Attributes are externally tagged one-key objects, e.g. `{ "description": "…" }` (confirmed live, 2026-12-13). */
export interface WireInvoice {
  currency: WireCurrency;
  amount?: string | null;
  data: { payment_hash: string; attrs: Record<string, unknown>[] };
}
export interface WirePayment {
  payment_hash: string; payment_preimage?: string | null; status: PaymentStatus;
  created_at: string; last_updated_at: string; failed_error?: string | null; fee: string;
}

// ---------- typed layer: what callers use ----------
// Amounts are integer shannons (Shannons), ids are `Hex` (0x + lower case), field names stay snake_case.

export type Currency = WireCurrency;

export interface NodeInfo {
  version: string; node_id: Hex; addresses: string[]; chain_hash: Hex;
  tlc_fee_proportional_millionths: number; channel_count: number; peers_count: number;
}
export interface Peer { node_id: Hex; address: string }
export interface Channel {
  channel_id: Hex; peer_node_id: Hex; is_public: boolean; enabled: boolean;
  /** Molecule OutPoint (tx hash ‖ index LE), as the node prints it; null while unfunded. */
  channel_outpoint: Hex | null;
  /** First 32 bytes of `channel_outpoint`. */
  funding_tx: Hex | null;
  /** `state_name` as the node prints it; compare through `isChannelReady`. */
  state: string;
  local_balance: Shannons; remote_balance: Shannons;
  offered_tlc_balance: Shannons; received_tlc_balance: Shannons;
  tlc_fee_proportional_millionths: number;
}
export interface Invoice {
  invoice_address: string;
  payment_hash: Hex;
  amount: Shannons | null;
  currency: Currency;
  description: string | null;
  /** Missing attribute means the node's default, `ckb_hash`. */
  hash_algorithm: HashAlgorithm;
  /** `payee_public_key` attribute; null when the invoice does not carry it. */
  payee_node_id: Hex | null;
  expiry_seconds: number | null;
  /** `data.timestamp`: creation time in ms; the node expires the invoice at this plus `expiry_seconds` */
  created_at_ms: number;
  /** the invoice carries a `udt_script` attribute (a UDT invoice, not CKB) */
  has_udt_script: boolean;
  /** `signature` present; `parse_invoice` accepts unsigned invoices, `send_payment` refuses them */
  signed: boolean;
}
export interface Payment {
  payment_hash: Hex;
  status: PaymentStatus;
  /** Present only after `Success` (and only if the node returns it). */
  preimage: Hex | null;
  fee: Shannons;
  failed_error: string | null;
  created_at: number; last_updated_at: number;
}

export interface ConnectPeerReq { address?: string; node_id?: Hex; save?: boolean }
export interface OpenChannelReq {
  node_id: Hex; funding_amount: Shannons; public?: boolean;
  tlc_expiry_delta?: number; tlc_min_value?: Shannons; tlc_fee_proportional_millionths?: number;
}
export interface AcceptChannelReq {
  temporary_channel_id: Hex; funding_amount: Shannons; tlc_fee_proportional_millionths?: number;
}
export interface ListChannelsReq { node_id?: Hex; include_closed?: boolean; only_pending?: boolean }
export interface UpdateChannelReq {
  channel_id: Hex; enabled?: boolean; tlc_expiry_delta?: number;
  tlc_minimum_value?: Shannons; tlc_fee_proportional_millionths?: number;
}
export interface NewInvoiceReq {
  amount: Shannons; currency: Currency; description?: string;
  payment_preimage?: Hex; hash_algorithm?: HashAlgorithm; expiry_seconds?: number;
}
/**
 * The node limits the fee to min(`max_fee_amount`, ceil(amount × `max_fee_rate` / 1000)); the rate defaults to 5
 * (0.5 %). Paying through a hop that takes 5 % needs `max_fee_rate >= 50` AND `max_fee_amount >= ceil(amount × 0.05)`.
 */
export interface SendPaymentReq { invoice: string; max_fee_amount: Shannons; max_fee_rate?: number; timeout_seconds?: number }

/** The typed interface both `createFnn` (real node) and `FakeFnn` nodes implement. */
export interface Fnn {
  node_info(): Promise<NodeInfo>;
  connect_peer(req: ConnectPeerReq): Promise<void>;
  list_peers(): Promise<Peer[]>;
  open_channel(req: OpenChannelReq): Promise<{ temporary_channel_id: Hex }>;
  accept_channel(req: AcceptChannelReq): Promise<{ channel_id: Hex }>;
  list_channels(req?: ListChannelsReq): Promise<Channel[]>;
  update_channel(req: UpdateChannelReq): Promise<void>;
  new_invoice(req: NewInvoiceReq): Promise<Invoice>;
  parse_invoice(invoice: string): Promise<Invoice>;
  send_payment(req: SendPaymentReq): Promise<Payment>;
  get_payment(payment_hash: Hex): Promise<Payment>;
}
