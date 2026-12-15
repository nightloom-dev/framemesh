import { bytesToHex, hexToBytes, sha256 } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { encodeNewInvoice, encodeSendPayment } from './codec.ts';
import { CHANNEL_MIN_FUNDING_SHANNONS } from './client.ts';
import { FnnRpcError } from './errors.ts';
import { readHash, readSafeInt } from './hex.ts';
import { peerIdOf } from './peerid.ts';
import { PUDGE_CHAIN_HASH } from './setup.ts';
import type {
  AcceptChannelReq, Channel, ConnectPeerReq, Currency, Fnn, Invoice, ListChannelsReq, NewInvoiceReq, NodeInfo, OpenChannelReq, Payment, Peer,
  SendPaymentReq, UpdateChannelReq,
} from './types.ts';

// In-memory nodes for unit tests of the other server parts, modelled on fnn v0.10.1 (see docs/modules/fnn.md):
// no routing graph (one hop at most), no persistence. Amounts are reserved when a payment is sent and move
// when it settles: payer -(amount + fee), hop +fee, payee +amount.

interface Side { node: string; balance: number; held: number; fee_ppm: number }
type ChannelState = 'ChannelReady' | 'NegotiatingFunding' | 'Closed';
/** `a` is the opener when the channel came from `open_channel`; `outpoint` is null until the channel is funded. */
interface FakeChannel {
  id: Hex; outpoint: Hex | null; a: Side; b: Side; enabled: boolean; state: ChannelState; funding: number;
}
interface Session {
  payment: Payment; payer: string; payee: string; amount: number; preimage: Hex;
  holds: { side: Side; n: number }[]; moves: { from: Side; to: Side; n: number }[];
}
interface StoredInvoice { invoice: Invoice; payee: string; preimage: Hex; created_at: number }

const hexOf = (n: number, bytes: number): Hex => `0x${n.toString(16).padStart(bytes * 2, '0')}`;
const NO_ROUTE = 'Send payment error: Failed to build route, ';
const NO_PATH = `${NO_ROUTE}PathFind error: no path found`; // live/send_payment.json (a fee above the limit: send_payment.json, stage 2)
const DEFAULT_MAX_FEE_RATE = 5; // per thousand, fiber/payment.rs
const ceilDiv = (a: number, b: number): number => Math.ceil(a / b);
const rpcError = (msg: string): never => { throw new FnnRpcError(-32000, msg); };
const involves = (c: FakeChannel, n: string): boolean => c.a.node === n || c.b.node === n;
const side = (c: FakeChannel, node: string): Side => (c.a.node === node ? c.a : c.b);
const free = (s: Side): number => s.balance - s.held;
const CHANNEL_RESERVE = CHANNEL_MIN_FUNDING_SHANNONS; // live: the opener's funding includes ~100 CKB reserve
const ADDR_RE = /^\/ip4\/\d{1,3}(?:\.\d{1,3}){3}\/tcp\/\d{1,5}\/p2p\/([1-9A-HJ-NP-Za-km-z]+)$/;

export interface FakeOptions {
  /** The first `get_payment` of an in-flight payment settles it to Success. */
  autoSettle?: boolean;
  /** Clock in ms; defaults to `Date.now`, so vitest fake timers move it. */
  now?: () => number;
  /** `open_channel` leaves a `Closed` record (funding aborted, live/list_channels.json) instead of a negotiating channel. */
  failOpens?: boolean;
  /** A dial shows up in `list_peers` (and allows `open_channel`) only after `FakeFnn.connectPending()`, as the live dial is queued. */
  deferConnections?: boolean;
  /**
   * A peer is listed as soon as the session opens, before its Init arrives (network.rs `on_peer_connected`, features None):
   * the first `open_channel` to each peer fails with `feature not found`, the next one works.
   */
  initLag?: boolean;
  /**
   * Each node funds from one cell: an `open_channel` that finds the opener, or the acceptor, with a channel of its own still
   * unfunded (`NegotiatingFunding`, opened or accepted by that node) fails at funding; the channel is `Closed` (aborted) at once, as live.
   * Source: live 2026-12-14, node log `Failed to fund channel ... need more capacity, value=100.0` (the Hub as acceptor while
   * its own open was funding), and the server install of the same day (three Hub opens at once: two lost the cell).
   */
  singleCell?: boolean;
}

export class FakeFnn {
  readonly nodes = new Map<string, FakeNode>();
  readonly channels: FakeChannel[] = [];
  readonly invoices = new Map<string, StoredInvoice>();
  readonly sessions = new Map<Hex, Session>();
  readonly opts: FakeOptions;
  seq = 1;
  readonly #pending: [FakeNode, FakeNode][] = [];
  constructor(opts: FakeOptions = {}) { this.opts = opts; }
  now(): number { return (this.opts.now ?? Date.now)(); }

  /** Add a node; its handle is the typed client interface. `fee_ppm` is what it charges for forwarding. */
  addNode(name: string, o: { fee_ppm?: number; currency?: Currency; addresses?: string[]; unreachable?: boolean } = {}): Fnn {
    const node = new FakeNode(this, name, hexOf(this.seq++, 33), o.fee_ppm ?? 1000, o.currency ?? 'Fibt', o.addresses ?? [], o.unreachable === true);
    this.nodes.set(name, node);
    return node;
  }

  /** Node id of `name` as the contract's Hex. */
  nodeId(name: string): Hex { return this.#node(name).id; }

  /** Test setup: a ready channel between two nodes with the given balances (shannons). */
  addChannel(a: string, b: string, bal: { a: number; b: number }): Hex {
    const na = this.#node(a), nb = this.#node(b);
    const ch: FakeChannel = {
      id: hexOf(this.seq++, 32),
      outpoint: `${hexOf(this.seq++, 32)}00000000`, // tx hash ‖ index (u32 LE)
      a: { node: a, balance: bal.a, held: 0, fee_ppm: na.fee_ppm },
      b: { node: b, balance: bal.b, held: 0, fee_ppm: nb.fee_ppm },
      enabled: true, state: 'ChannelReady', funding: bal.a + bal.b,
    };
    this.channels.push(ch);
    na.peers.add(b); nb.peers.add(a);
    return ch.id;
  }

  /**
   * Test control: the negotiating channel `temporary_channel_id` (from `open_channel`) becomes ready, like the node
   * does once the funding transaction is confirmed. It gets a final id and an outpoint (tx hash ‖ index LE);
   * the opener's balance is the funding minus its reserve (docs/modules/fnn.md). Returns the final channel id.
   */
  markReady(temporary_channel_id: Hex, o: { channel_id?: Hex; outpoint?: Hex } = {}): Hex {
    const ch = this.channels.find((c) => c.id === temporary_channel_id && c.state === 'NegotiatingFunding')
      ?? rpcError('fake: no negotiating channel with this id');
    ch.id = o.channel_id ?? hexOf(this.seq++, 32);
    ch.outpoint = o.outpoint ?? `${hexOf(this.seq++, 32)}00000000`;
    ch.a.balance = ch.funding - CHANNEL_RESERVE;
    ch.state = 'ChannelReady';
    return ch.id;
  }

  /** Test control: every queued dial (see `deferConnections`) is established. */
  connectPending(): void {
    for (const [a, b] of this.#pending.splice(0)) a.link(b);
  }
  /** Used by nodes: a dial that is established now or queued. */
  dial(a: FakeNode, b: FakeNode): void {
    if (this.opts.deferConnections) this.#pending.push([a, b]); else a.link(b);
  }

  /** Spendable balance (not held by in-flight payments) of `name` in channel `id`. */
  balance(name: string, id: Hex): number {
    const ch = this.channels.find((c) => c.id === id) ?? rpcError('no such channel');
    return free(side(ch, name));
  }

  /** Funds owned by `name` over all its channels, in-flight holds included. */
  totalBalance(name: string): number {
    return this.channels.filter((c) => involves(c, name)).reduce((s, c) => s + side(c, name).balance, 0);
  }

  /** Test control: an in-flight payment becomes Success (balances move, preimage appears and stays). */
  settle(payment_hash: Hex): void {
    const s = this.#inflight(payment_hash);
    for (const h of s.holds) h.side.held -= h.n;
    for (const m of s.moves) { m.from.balance -= m.n; m.to.balance += m.n; }
    s.payment = { ...s.payment, status: 'Success', preimage: s.preimage, last_updated_at: this.now() };
  }

  /** Test control: an in-flight payment becomes Failed; holds are released, no balance moves. */
  fail(payment_hash: Hex, reason = 'fake: failed on request'): void {
    const s = this.#inflight(payment_hash);
    for (const h of s.holds) h.side.held -= h.n;
    s.payment = { ...s.payment, status: 'Failed', failed_error: reason, last_updated_at: this.now() };
  }

  #node(name: string): FakeNode { return this.nodes.get(name) ?? rpcError(`no node ${name}`); }
  #inflight(h: Hex): Session {
    const s = this.sessions.get(h) ?? rpcError('no such payment');
    if (s.payment.status !== 'Inflight') throw new Error(`payment is ${s.payment.status}`);
    return s;
  }
}

class FakeNode implements Fnn {
  readonly peers = new Set<string>();
  readonly net: FakeFnn;
  readonly name: string;
  readonly id: Hex;
  readonly fee_ppm: number;
  readonly currency: Currency;
  readonly addresses: string[];
  readonly peerId: string;
  readonly unreachable: boolean;
  /** Nodes whose address this node has learnt (it dialled them by address, or they are connected). */
  readonly known = new Set<string>();
  constructor(net: FakeFnn, name: string, id: Hex, fee_ppm: number, currency: Currency, addresses: string[], unreachable: boolean) {
    this.unreachable = unreachable;
    this.net = net; this.name = name; this.id = id; this.fee_ppm = fee_ppm; this.currency = currency;
    this.addresses = addresses; this.peerId = peerIdOf(id);
  }
  readonly #initDone = new Set<string>();
  #address(): string { return `/ip4/127.0.0.1/tcp/8228/p2p/${this.peerId}`; }

  #mine(): FakeChannel[] { return this.net.channels.filter((c) => involves(c, this.name)); }

  async node_info(): Promise<NodeInfo> {
    return {
      version: '0.10.1-fake', node_id: this.id, addresses: [...this.addresses], // empty on a live node (live/node_info.json)
      chain_hash: PUDGE_CHAIN_HASH as Hex, tlc_fee_proportional_millionths: this.fee_ppm, // live: the test network
      channel_count: this.#listed({}).length, peers_count: this.peers.size,
    };
  }
  link(other: FakeNode): void {
    this.peers.add(other.name); other.peers.add(this.name);
    this.known.add(other.name); other.known.add(this.name);
  }
  /**
   * Like the live node: returns when the dial is queued, and a dial that cannot succeed (unknown or unreachable peer id)
   * resolves too, without a connection. Live needs the address form `/ip4/<ip>/tcp/<port>/p2p/<PeerId>`
   * (live/connect_peer.json); the node announces no address itself, so a node-id-only dial works only for a peer
   * whose address is already known.
   */
  async connect_peer(r: ConnectPeerReq): Promise<void> {
    const peerId = r.address === undefined ? undefined : (ADDR_RE.exec(r.address)?.[1] ?? rpcError('fake: bad address'));
    const other = [...this.net.nodes.values()].find((n) => (peerId === undefined ? n.id === r.node_id : n.peerId === peerId));
    if (peerId === undefined && !(other && this.known.has(other.name))) rpcError('fake: no address known for this peer');
    if (!other || other.unreachable) return;
    if (other === this) rpcError('fake: cannot connect to self');
    this.known.add(other.name);
    this.net.dial(this, other);
  }
  async list_peers(): Promise<Peer[]> {
    return [...this.peers].map((n) => ({ node_id: this.net.nodes.get(n)!.id, address: this.net.nodes.get(n)!.#address() }));
  }
  /** Like the node: answers with a temporary id at once, the channel negotiates until `FakeFnn.markReady`. */
  async open_channel(r: OpenChannelReq): Promise<{ temporary_channel_id: Hex }> {
    const other = [...this.net.nodes.values()].find((n) => n.id === r.node_id) ?? rpcError('fake: unknown peer');
    if (!this.peers.has(other.name)) rpcError('fake: peer is not connected');
    if (r.funding_amount < CHANNEL_MIN_FUNDING_SHANNONS) rpcError('fake: funding amount is below the minimum');
    if (this.net.opts.initLag && !this.#initDone.has(other.name)) { this.#initDone.add(other.name); rpcError('feature not found'); }
    const mine: Side = { node: this.name, balance: 0, held: 0, fee_ppm: r.tlc_fee_proportional_millionths ?? this.fee_ppm };
    const theirs: Side = { node: other.name, balance: 0, held: 0, fee_ppm: other.fee_ppm };
    const busy = (n: string) => this.net.channels.some((c) => c.state === 'NegotiatingFunding' && (c.a.node === n || c.b.node === n)); // an accepted channel holds the acceptor's 100 CKB cell too
    const failed = this.net.opts.failOpens === true || (this.net.opts.singleCell === true && (busy(this.name) || busy(other.name)));
    const id = hexOf(this.net.seq++, 32);
    this.net.channels.push({
      id, outpoint: null, a: mine, b: theirs, enabled: !failed, state: failed ? 'Closed' : 'NegotiatingFunding',
      funding: r.funding_amount,
    });
    return { temporary_channel_id: id };
  }
  /** A live node accepts on its own, so there is never a pending request: any id is unknown (live/accept_channel.json). */
  async accept_channel(r: AcceptChannelReq): Promise<{ channel_id: Hex }> {
    return rpcError(`Invalid parameter: No channel with temp id Hash256(${r.temporary_channel_id}) found`);
  }
  /**
   * Visible set per the live answers (live/list_channels.json, docs/modules/fnn.md); `opener` is node `a`. The acceptor
   * side models only a request that is never accepted (it stays pending on the acceptor; the fake has no auto-accept).
   */
  #listed(r: ListChannelsReq): FakeChannel[] {
    if (r.only_pending && r.include_closed) rpcError('only_pending and include_closed are mutually exclusive');
    return this.#mine().filter((c) => {
      if (c.state === 'ChannelReady') return !r.only_pending;
      if (c.state === 'NegotiatingFunding') return c.a.node === this.name || r.only_pending === true;
      return c.a.node === this.name && r.only_pending === true; // a failed open is the opener's record; the node lists it only with only_pending
    });
  }
  async list_channels(r: ListChannelsReq = {}): Promise<Channel[]> {
    return this.#listed(r).flatMap((c) => {
      const me = side(c, this.name), them = c.a.node === this.name ? c.b : c.a;
      const peer = this.net.nodes.get(them.node)!;
      if (r.node_id && r.node_id !== peer.id) return [];
      const ready = c.state === 'ChannelReady', closed = c.state === 'Closed';
      // The acceptor's record of a request it has not accepted: not public, fee 0 (live/list_channels.json, `more`).
      const incoming = c.state === 'NegotiatingFunding' && c.a.node !== this.name;
      // Records of aborted opens, live/list_channels.json: local_balance is the funding, not public, fee 0.
      return [{
        channel_id: c.id, peer_node_id: peer.id, is_public: !closed && !incoming, channel_outpoint: c.outpoint,
        enabled: ready ? c.enabled : c.state === 'NegotiatingFunding' && c.a.node === this.name, // live: acceptor's request is disabled
        funding_tx: c.outpoint === null ? null : `0x${c.outpoint.slice(2, 66)}` as Hex, state: c.state,
        local_balance: ready ? free(me) : closed ? c.funding : 0, remote_balance: ready ? free(them) : 0,
        offered_tlc_balance: me.held, received_tlc_balance: them.held,
        tlc_fee_proportional_millionths: closed || incoming ? 0 : me.fee_ppm,
      }];
    });
  }
  async update_channel(r: UpdateChannelReq): Promise<void> {
    const c = this.#mine().find((x) => x.id === r.channel_id) ?? rpcError('fake: no such channel');
    if (r.enabled !== undefined) c.enabled = r.enabled;
    if (r.tlc_fee_proportional_millionths !== undefined) side(c, this.name).fee_ppm = r.tlc_fee_proportional_millionths;
  }

  async new_invoice(r: NewInvoiceReq): Promise<Invoice> {
    encodeNewInvoice(r); // same input checks as the real client (amount, preimage length, ...)
    if (r.currency !== this.currency) rpcError(`Currency must be ${this.currency} with the chain network`);
    const algo = r.hash_algorithm ?? 'ckb_hash';
    if (algo !== 'sha256') rpcError('fake: only sha256 invoices');
    const preimage = r.payment_preimage ?? bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    const payment_hash = await sha256(hexToBytes(preimage));
    for (const v of this.net.invoices.values()) {
      if (v.payee === this.name && v.invoice.payment_hash === payment_hash) rpcError('invoice already exists');
    }
    const invoice_address = `fibt1fake${payment_hash.slice(2, 18)}${this.net.seq++}`;
    const invoice: Invoice = {
      invoice_address, payment_hash, amount: r.amount, currency: r.currency, description: r.description ?? null,
      hash_algorithm: algo, payee_node_id: this.id, expiry_seconds: r.expiry_seconds ?? null,
      created_at_ms: this.net.now(), has_udt_script: false, signed: true,
    };
    this.net.invoices.set(invoice_address, { invoice, payee: this.name, preimage, created_at: this.net.now() });
    return { ...invoice };
  }
  async parse_invoice(address: string): Promise<Invoice> {
    return { ...(this.net.invoices.get(address) ?? rpcError('fake: invoice is invalid')).invoice };
  }

  /** Errors like the node: the session is recorded as Failed and the call throws a JSON-RPC error. */
  async send_payment(r: SendPaymentReq): Promise<Payment> {
    const net = this.net;
    const wire = encodeSendPayment(r);
    const inv = net.invoices.get(r.invoice) ?? rpcError('invoice is invalid');
    if (inv.invoice.currency !== this.currency) {
      rpcError(`invoice currency ${inv.invoice.currency} does not match node currency ${this.currency}`);
    }
    const { expiry_seconds } = inv.invoice;
    if (expiry_seconds !== null && net.now() >= inv.created_at + expiry_seconds * 1000) rpcError('invoice is expired');
    const hash = inv.invoice.payment_hash;
    const old = net.sessions.get(hash);
    if (old && old.payment.status !== 'Failed') {
      rpcError(`InvalidParameter: Payment session already exists: Hash256(${hash}) with payment session status: ${old.payment.status}`);
    }
    const amount = inv.invoice.amount ?? rpcError('amount is missing');
    const now = net.now();
    const session: Session = {
      payment: { payment_hash: hash, status: 'Inflight', preimage: null, fee: 0, failed_error: null, created_at: now, last_updated_at: now },
      payer: this.name, payee: inv.payee, amount, preimage: inv.preimage, holds: [], moves: [],
    };
    net.sessions.set(hash, session);
    const failWith = (reason: string): never => {
      session.payment = { ...session.payment, status: 'Failed', failed_error: reason };
      return rpcError(reason);
    };

    const rate = wire.max_fee_rate === undefined ? DEFAULT_MAX_FEE_RATE : readSafeInt(wire.max_fee_rate, 'max_fee_rate');
    const limit = Math.min(r.max_fee_amount, ceilDiv(amount * rate, 1000));
    const hold = (s: Side, n: number) => { s.held += n; session.holds.push({ side: s, n }); };
    const live = (a: string, b: string) => net.channels.find((c) => c.enabled && c.state === 'ChannelReady' && involves(c, a) && involves(c, b));

    if (inv.payee === this.name) failWith('allow_self_payment is not enabled, can not pay to self');
    // live/send_payment.json, get_payment.json: the payer's own largest outbound balance is below the amount (no channel: 0).
    const outbound = Math.max(0, ...net.channels.filter((c) => c.enabled && c.state === 'ChannelReady' && involves(c, this.name)).map((c) => free(side(c, this.name))));
    if (outbound < amount) failWith(`${NO_ROUTE}Insufficient balance: max outbound liquidity ${outbound} is insufficient, required amount: ${amount}`);
    const direct = live(this.name, inv.payee);
    if (direct) {
      const mine = side(direct, this.name);
      hold(mine, amount);
      session.moves.push({ from: mine, to: side(direct, inv.payee), n: amount });
    } else {
      let reason = NO_PATH;
      for (const hop of net.nodes.values()) {
        const first = live(this.name, hop.name), second = live(hop.name, inv.payee);
        if (hop.name === this.name || hop.name === inv.payee || !first || !second) continue;
        const out = side(second, hop.name);
        const fee = ceilDiv(amount * out.fee_ppm, 1_000_000);
        if (fee > limit) continue; // live: a fee above the limit is just "no path found" (live/send_payment.json)
        const mine = side(first, this.name);
        if (free(mine) < amount + fee || free(out) < amount) continue;
        hold(mine, amount + fee);
        hold(out, amount);
        session.moves.push(
          { from: mine, to: side(first, hop.name), n: amount + fee },
          { from: out, to: side(second, inv.payee), n: amount },
        );
        session.payment.fee = fee;
        reason = '';
        break;
      }
      if (reason) failWith(reason);
    }
    return { ...session.payment, status: 'Created' }; // the node's first answer; later polls say Inflight
  }

  async get_payment(h: Hex): Promise<Payment> {
    const hash = readHash(h, 'payment_hash');
    const s = this.net.sessions.get(hash);
    if (!s || s.payer !== this.name) rpcError(`InvalidParameter: Payment session not found: Hash256(${hash})`);
    if (s!.payment.status === 'Inflight' && this.net.opts.autoSettle) this.net.settle(hash);
    return { ...s!.payment };
  }
}
