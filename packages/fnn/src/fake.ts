import { bytesToHex, hexToBytes, sha256 } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { encodeNewInvoice, encodeSendPayment } from './codec.ts';
import { FnnRpcError } from './errors.ts';
import { readHash, readSafeInt } from './hex.ts';
import type {
  Channel, ConnectPeerReq, Currency, Fnn, Invoice, ListChannelsReq, NewInvoiceReq, NodeInfo, Payment, Peer,
  SendPaymentReq, UpdateChannelReq,
} from './types.ts';

// In-memory nodes for unit tests of the other server parts, modelled on fnn v0.10.1 (see docs/modules/fnn.md):
// no routing graph (one hop at most), no persistence. Amounts are reserved when a payment is sent and move
// when it settles: payer -(amount + fee), hop +fee, payee +amount.

interface Side { node: string; balance: number; held: number; fee_ppm: number }
interface FakeChannel { id: Hex; outpoint: Hex; a: Side; b: Side; enabled: boolean }
interface Session {
  payment: Payment; payer: string; payee: string; amount: number; preimage: Hex;
  holds: { side: Side; n: number }[]; moves: { from: Side; to: Side; n: number }[];
}
interface StoredInvoice { invoice: Invoice; payee: string; preimage: Hex; created_at: number }

const hexOf = (n: number, bytes: number): Hex => `0x${n.toString(16).padStart(bytes * 2, '0')}`;
const DEFAULT_MAX_FEE_RATE = 5; // per thousand, fiber/payment.rs
const ceilDiv = (a: number, b: number): number => Math.ceil(a / b);
const rpcError = (msg: string): never => { throw new FnnRpcError(-32000, msg); };
const involves = (c: FakeChannel, n: string): boolean => c.a.node === n || c.b.node === n;
const side = (c: FakeChannel, node: string): Side => (c.a.node === node ? c.a : c.b);
const free = (s: Side): number => s.balance - s.held;

export interface FakeOptions {
  /** The first `get_payment` of an in-flight payment settles it to Success. */
  autoSettle?: boolean;
  /** Clock in ms; defaults to `Date.now`, so vitest fake timers move it. */
  now?: () => number;
}

export class FakeFnn {
  readonly nodes = new Map<string, FakeNode>();
  readonly channels: FakeChannel[] = [];
  readonly invoices = new Map<string, StoredInvoice>();
  readonly sessions = new Map<Hex, Session>();
  readonly opts: FakeOptions;
  seq = 1;
  constructor(opts: FakeOptions = {}) { this.opts = opts; }
  now(): number { return (this.opts.now ?? Date.now)(); }

  /** Add a node; its handle is the typed client interface. `fee_ppm` is what it charges for forwarding. */
  addNode(name: string, o: { fee_ppm?: number; currency?: Currency } = {}): Fnn {
    const node = new FakeNode(this, name, hexOf(this.seq++, 33), o.fee_ppm ?? 1000, o.currency ?? 'Fibt');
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
      enabled: true,
    };
    this.channels.push(ch);
    na.peers.add(b); nb.peers.add(a);
    return ch.id;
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
  constructor(net: FakeFnn, name: string, id: Hex, fee_ppm: number, currency: Currency) {
    this.net = net; this.name = name; this.id = id; this.fee_ppm = fee_ppm; this.currency = currency;
  }

  #mine(): FakeChannel[] { return this.net.channels.filter((c) => involves(c, this.name)); }

  async node_info(): Promise<NodeInfo> {
    return {
      version: '0.10.1-fake', node_id: this.id, addresses: [`/ip4/127.0.0.1/tcp/8228/p2p/fake-${this.name}`],
      chain_hash: hexOf(0, 32), tlc_fee_proportional_millionths: this.fee_ppm,
      channel_count: this.#mine().length, peers_count: this.peers.size,
    };
  }
  async connect_peer(r: ConnectPeerReq): Promise<void> {
    const other = [...this.net.nodes.values()].find((n) => n.id === r.node_id) ?? rpcError('fake: unknown peer');
    this.peers.add(other.name); other.peers.add(this.name);
  }
  async list_peers(): Promise<Peer[]> {
    return [...this.peers].map((n) => ({ node_id: this.net.nodes.get(n)!.id, address: `/ip4/127.0.0.1/tcp/8228/p2p/fake-${n}` }));
  }
  async open_channel(): Promise<{ temporary_channel_id: Hex }> {
    return rpcError('fake: use FakeFnn.addChannel to set channels up');
  }
  async accept_channel(): Promise<{ channel_id: Hex }> {
    return rpcError('fake: use FakeFnn.addChannel to set channels up');
  }
  async list_channels(r: ListChannelsReq = {}): Promise<Channel[]> {
    return this.#mine().flatMap((c) => {
      const me = side(c, this.name), them = c.a.node === this.name ? c.b : c.a;
      const peer = this.net.nodes.get(them.node)!;
      if (r.node_id && r.node_id !== peer.id) return [];
      return [{
        channel_id: c.id, peer_node_id: peer.id, is_public: true, enabled: c.enabled, channel_outpoint: c.outpoint,
        funding_tx: `0x${c.outpoint.slice(2, 66)}` as Hex, state: 'ChannelReady', local_balance: free(me),
        remote_balance: free(them), offered_tlc_balance: me.held, received_tlc_balance: them.held,
        tlc_fee_proportional_millionths: me.fee_ppm,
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
      created_at_ms: this.net.now(), signed: true,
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
      rpcError(`Payment session already exists: ${hash} with payment session status: ${old.payment.status}`);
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
    const live = (a: string, b: string) => net.channels.find((c) => c.enabled && involves(c, a) && involves(c, b));

    if (inv.payee === this.name) failWith('allow_self_payment is not enabled, can not pay to self');
    const direct = live(this.name, inv.payee);
    if (direct) {
      const mine = side(direct, this.name);
      if (free(mine) < amount) failWith('insufficient balance');
      hold(mine, amount);
      session.moves.push({ from: mine, to: side(direct, inv.payee), n: amount });
    } else {
      let reason = 'no route';
      for (const hop of net.nodes.values()) {
        const first = live(this.name, hop.name), second = live(hop.name, inv.payee);
        if (hop.name === this.name || hop.name === inv.payee || !first || !second) continue;
        const out = side(second, hop.name);
        const fee = ceilDiv(amount * out.fee_ppm, 1_000_000);
        if (fee > limit) { reason = `fee ${fee} above the limit ${limit}`; continue; }
        const mine = side(first, this.name);
        if (free(mine) < amount + fee || free(out) < amount) { reason = 'insufficient balance'; continue; }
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
    if (!s || s.payer !== this.name) rpcError('Payment session not found');
    if (s!.payment.status === 'Inflight' && this.net.opts.autoSettle) this.net.settle(hash);
    return { ...s!.payment };
  }
}
