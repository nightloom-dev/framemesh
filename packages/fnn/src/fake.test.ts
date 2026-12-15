import { hexToBytes, sha256 } from '@framemesh/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FnnRangeError, FnnRpcError, FnnShapeError, paidPreimage } from './index.ts';
import type { Fnn } from './index.ts';
import { FakeFnn, loadFixture, type Fixture } from './fixtures.ts';
import { peerIdOf } from './peerid.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const KEY = `0x${'ab'.repeat(32)}` as const;
const pay = (n: Fnn, invoice: string, extra = {}) => n.send_payment({ invoice, max_fee_amount: 10_000, max_fee_rate: 100, ...extra });

/** artist -> hub -> worker, hub charges 5% (50000 ppm) on its channel towards the worker. */
function net(opts = {}, bal = { ah: 1_000_000, hw: 1_000_000 }) {
  const fake = new FakeFnn(opts);
  const artist = fake.addNode('artist');
  const hub = fake.addNode('hub', { fee_ppm: 50_000 });
  const worker = fake.addNode('worker');
  fake.addChannel('artist', 'hub', { a: bal.ah, b: 0 });
  fake.addChannel('hub', 'worker', { a: bal.hw, b: 0 });
  return { fake, artist, hub, worker };
}
const inv = (n: Fnn, amount = 10_000, extra = {}) =>
  n.new_invoice({ amount, currency: 'Fibt', hash_algorithm: 'sha256', ...extra });

afterEach(() => vi.useRealTimers());

describe('FakeFnn payments', () => {
  it('invoice -> payment -> preimage; SHA-256(preimage) = payment_hash; payer loss = payee gain + hop fee', async () => {
    const { fake, artist, worker } = net();
    const i = await inv(worker, 10_000, { payment_preimage: KEY, description: 'j:0' });
    expect(i.payment_hash).toBe(await sha256(hexToBytes(KEY)));
    expect(await artist.parse_invoice(i.invoice_address)).toMatchObject({
      amount: 10_000, hash_algorithm: 'sha256', description: 'j:0', payee_node_id: fake.nodeId('worker'),
    });
    const before = { a: fake.totalBalance('artist'), h: fake.totalBalance('hub'), w: fake.totalBalance('worker') };
    const sent = await pay(artist, i.invoice_address);
    expect(sent).toMatchObject({ status: 'Created', preimage: null, fee: 500 });
    expect(await artist.get_payment(i.payment_hash)).toMatchObject({ status: 'Inflight', preimage: null, fee: 500 });
    expect(fake.totalBalance('artist')).toBe(before.a);

    fake.settle(i.payment_hash);
    const paid = await artist.get_payment(i.payment_hash);
    expect(paid.status).toBe('Success');
    expect(await sha256(hexToBytes(paidPreimage(paid)))).toBe(i.payment_hash);
    expect(paidPreimage(await artist.get_payment(i.payment_hash))).toBe(KEY);

    const gain = fake.totalBalance('worker') - before.w;
    const hopGain = fake.totalBalance('hub') - before.h;
    expect(gain).toBe(10_000);
    expect(hopGain).toBe(500);
    expect(before.a - fake.totalBalance('artist')).toBe(gain + hopGain);
  });

  it('hop fee is rounded up: 10_001 at 5% is 501, not 500', async () => {
    const { artist, worker } = net();
    const i = await inv(worker, 10_001);
    expect((await pay(artist, i.invoice_address)).fee).toBe(501);
  });

  it('fee limit is min(max_fee_amount, ceil(amount x rate / 1000)), default rate 5 per thousand', async () => {
    const { artist, worker } = net();
    const i = await inv(worker);
    // default rate: 10_000 x 5 / 1000 = 50 < 500, whatever the amount limit. Live (send_payment.json `more`, stage 2): the refusal is "no path found"
    await expect(artist.send_payment({ invoice: i.invoice_address, max_fee_amount: 10 ** 9 })).rejects.toThrow(/no path found/);
    // rate ok (50 -> 500), amount limit 499 too low
    await expect(artist.send_payment({ invoice: i.invoice_address, max_fee_amount: 499, max_fee_rate: 50 })).rejects.toThrow(/no path found/);
    // both ok
    expect((await artist.send_payment({ invoice: i.invoice_address, max_fee_amount: 500, max_fee_rate: 50 })).fee).toBe(500);
  });

  it('a failed send throws the client error class, the session is Failed, and exactly a retry is allowed', async () => {
    const { fake, artist, worker } = net();
    const i = await inv(worker);
    const e = await artist.send_payment({ invoice: i.invoice_address, max_fee_amount: 1 }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FnnRpcError);
    expect(await artist.get_payment(i.payment_hash)).toMatchObject({ status: 'Failed', preimage: null });
    expect(fake.totalBalance('worker')).toBe(0);
    const again = await pay(artist, i.invoice_address); // retry after Failed
    expect(again.status).toBe('Created');
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/session already exists/);
    fake.fail(i.payment_hash, 'no route');
    expect(await artist.get_payment(i.payment_hash)).toMatchObject({ status: 'Failed', failed_error: 'no route' });
    expect((await pay(artist, i.invoice_address)).status).toBe('Created');
    fake.settle(i.payment_hash);
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/session already exists/);
  });

  it('holds in-flight amounts: two 10_000 payments on a 15_000 channel do not both go through', async () => {
    const fake = new FakeFnn();
    const a = fake.addNode('a'), b = fake.addNode('b');
    const ch = fake.addChannel('a', 'b', { a: 15_000, b: 0 });
    const i1 = await inv(b), i2 = await inv(b);
    await pay(a, i1.invoice_address);
    expect(fake.balance('a', ch)).toBe(5_000);
    // ASSUMPTION, not checked on a live node: "max outbound liquidity" is the largest single channel balance of the payer (it may be the sum of all channels).
    await expect(pay(a, i2.invoice_address)).rejects.toThrow(/Insufficient balance: max outbound liquidity 5000 is insufficient, required amount: 10000/); // text of live/send_payment.json
    fake.fail(i1.payment_hash);
    expect(fake.balance('a', ch)).toBe(15_000);
    await pay(a, i2.invoice_address);
    fake.settle(i2.payment_hash);
    expect([fake.balance('a', ch), fake.balance('b', ch)]).toEqual([5_000, 10_000]);
  });

  it('checks the hub side of the second hop: payer has enough, hub channel to the worker does not', async () => {
    const { artist, worker } = net({}, { ah: 1_000_000, hw: 9_000 });
    const i = await inv(worker);
    // ASSUMPTION, no live observation: a hop without liquidity is unrouteable like a fee above the limit ("no path found");
    // live only showed "Insufficient balance" for the payer's own outbound liquidity.
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/no path found/);
  });

  it('a disabled channel does not route (ASSUMPTION, no live observation: the payer\'s only channel is disabled, so its outbound liquidity is 0)', async () => {
    const { artist, hub, worker } = net();
    const [c] = await hub.list_channels();
    await hub.update_channel({ channel_id: c!.channel_id, enabled: false });
    const i = await inv(worker);
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/Insufficient balance: max outbound liquidity 0/);
  });

  it('direct channel pays no fee; autoSettle goes Created -> Inflight -> Success', async () => {
    const { fake, hub, worker } = net({ autoSettle: true });
    const i = await inv(worker, 1000);
    expect((await pay(hub, i.invoice_address)).status).toBe('Created');
    expect(await hub.get_payment(i.payment_hash)).toMatchObject({ status: 'Success', fee: 0 });
    expect(fake.totalBalance('worker')).toBe(1000);
  });

  it('no route is a failed session with an error', async () => {
    const { fake, artist } = net();
    const island = fake.addNode('island');
    const i = await inv(island, 1);
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/no path found/);
    expect((await artist.get_payment(i.payment_hash)).status).toBe('Failed');
  });
});

describe('FakeFnn more', () => {
  it('rate limit rounds up: 10_001 at rate 50 allows a 501 fee', async () => {
    const { artist, worker } = net();
    const i = await inv(worker, 10_001);
    expect((await artist.send_payment({ invoice: i.invoice_address, max_fee_amount: 10_000, max_fee_rate: 50 })).fee).toBe(501);
  });

  it('holds the hub outgoing channel too: a second payment cannot reuse the same hub funds', async () => {
    const { fake, artist, worker } = net({}, { ah: 1_000_000, hw: 15_000 });
    const i1 = await inv(worker), i2 = await inv(worker);
    await pay(artist, i1.invoice_address);
    // ASSUMPTION, no live observation (see above): the hub's held funds make the route unavailable: "no path found".
    await expect(pay(artist, i2.invoice_address)).rejects.toThrow(/no path found/);
    fake.settle(i1.payment_hash);
  });

  it('autoSettle accepts an upper-case hash', async () => {
    const { fake, artist, worker } = net({ autoSettle: true });
    const i = await inv(worker);
    await pay(artist, i.invoice_address);
    const upper = `0x${i.payment_hash.slice(2).toUpperCase()}` as typeof i.payment_hash;
    expect((await artist.get_payment(upper)).status).toBe('Success');
    expect(fake.totalBalance('worker')).toBe(10_000);
  });

  it('the four balances of a channel sum to its capacity from both sides, with a payment in flight', async () => {
    const { fake, artist, hub, worker } = net();
    const i = await inv(worker, 10_000);
    await pay(artist, i.invoice_address);
    for (const [a, b] of [[artist, hub], [hub, artist], [hub, worker], [worker, hub]] as const) {
      const peer = (await b.node_info()).node_id;
      const [c] = await a.list_channels({ node_id: peer });
      expect(c!.local_balance + c!.offered_tlc_balance + c!.remote_balance + c!.received_tlc_balance).toBe(1_000_000);
    }
    fake.settle(i.payment_hash);
  });

  it('paying one\'s own invoice is refused like the node does', async () => {
    const { artist } = net();
    const i = await inv(artist);
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/can not pay to self/);
    expect((await artist.get_payment(i.payment_hash)).status).toBe('Failed');
  });
});

describe('FakeFnn invoices', () => {
  it('a payment hash that exists is an error', async () => {
    const { worker } = net();
    await inv(worker, 1, { payment_preimage: KEY });
    await expect(inv(worker, 1, { payment_preimage: KEY })).rejects.toThrow(/invoice already exists/);
  });

  it('currency is the node\'s own, on new_invoice and on send_payment', async () => {
    const fake = new FakeFnn();
    const a = fake.addNode('a', { currency: 'Fibd' }), b = fake.addNode('b');
    fake.addChannel('a', 'b', { a: 100, b: 0 });
    await expect(b.new_invoice({ amount: 1, currency: 'Fibb', hash_algorithm: 'sha256' })).rejects.toThrow(/Currency must be Fibt/);
    const i = await inv(b, 1);
    await expect(pay(a, i.invoice_address)).rejects.toThrow(/does not match node currency/);
  });

  it('expiry comes from the injected clock; no expiry never expires', async () => {
    vi.useFakeTimers();
    const fake = new FakeFnn();
    const a = fake.addNode('a'), b = fake.addNode('b');
    fake.addChannel('a', 'b', { a: 100, b: 0 });
    const short = await inv(b, 1, { expiry_seconds: 60 }), forever = await inv(b, 1);
    vi.advanceTimersByTime(59_000);
    await pay(a, short.invoice_address);
    fake.fail(short.payment_hash);
    vi.advanceTimersByTime(2_000);
    await expect(pay(a, short.invoice_address)).rejects.toThrow(/invoice is expired/);
    vi.advanceTimersByTime(10 ** 10);
    await pay(a, forever.invoice_address);
  });

  it('validates input like the real client', async () => {
    const { worker, artist } = net();
    await expect(inv(worker, -1)).rejects.toThrow(FnnRangeError);
    await expect(inv(worker, 1.5)).rejects.toThrow(FnnRangeError);
    await expect(inv(worker, 1, { payment_preimage: '0x1234' })).rejects.toThrow(FnnShapeError);
    const i = await inv(worker);
    await expect(artist.send_payment({ invoice: i.invoice_address, max_fee_amount: 0.5 })).rejects.toThrow(FnnRangeError);
  });

  it('invoices made by new_invoice carry the payee key', async () => {
    const { fake, worker } = net();
    expect((await inv(worker)).payee_node_id).toBe(fake.nodeId('worker'));
  });
});

describe('FakeFnn views', () => {
  it('answers node_info, list_peers and list_channels (with a 36-byte outpoint) for health views', async () => {
    const { fake, artist, hub } = net();
    expect(await artist.node_info()).toMatchObject({ node_id: fake.nodeId('artist'), channel_count: 1, peers_count: 1 });
    expect((await hub.list_peers()).map((p) => p.node_id).sort()).toEqual([fake.nodeId('artist'), fake.nodeId('worker')].sort());
    const [c] = await artist.list_channels();
    expect(c).toMatchObject({ state: 'ChannelReady', local_balance: 1_000_000, remote_balance: 0, peer_node_id: fake.nodeId('hub') });
    expect(c!.channel_outpoint).toMatch(/^0x[0-9a-f]{64}00000000$/);
    expect(c!.funding_tx).toBe(`0x${c!.channel_outpoint!.slice(2, 66)}`);
    await artist.update_channel({ channel_id: c!.channel_id, tlc_fee_proportional_millionths: 7 });
    expect((await artist.list_channels())[0]?.tlc_fee_proportional_millionths).toBe(7);
  });
});

describe('FakeFnn follows the live node (live/ fixtures)', () => {
  const live = (name: string) => loadFixture(join(import.meta.dirname, '..', 'fixtures', 'live', `${name}.json`)) as Fixture & { more: Fixture[] };
  const FIVE = { amount: 10_000_000_000 };
  function pair(opts = {}) {
    const fake = new FakeFnn(opts);
    const a = fake.addNode('a'), b = fake.addNode('b');
    return { fake, a, b };
  }
  const addr = (fake: FakeFnn, who: string) => `/ip4/10.0.0.2/tcp/8228/p2p/${peerIdOf(fake.nodeId(who))}`;

  it('node_info.addresses is empty by default (live/node_info.json) and settable', async () => {
    expect((live('node_info').response as { addresses: unknown[] }).addresses).toEqual([]);
    const fake = new FakeFnn();
    expect((await fake.addNode('a').node_info()).addresses).toEqual([]);
    expect((await fake.addNode('b', { addresses: ['/ip4/1.2.3.4/tcp/8228'] }).node_info()).addresses).toEqual(['/ip4/1.2.3.4/tcp/8228']);
  });

  it('connect_peer takes /ip4/<ip>/tcp/<port>/p2p/<PeerId> and finds the node by peer id (live/connect_peer.json)', async () => {
    expect((live('connect_peer').request as { address: string }).address).toMatch(/^\/ip4\/[\d.]+\/tcp\/\d+\/p2p\/Qm/);
    const { fake, a, b } = pair();
    await a.connect_peer({ address: addr(fake, 'b') });
    expect((await a.list_peers()).map((p) => p.node_id)).toEqual([fake.nodeId('b')]);
    expect((await b.list_peers()).map((p) => p.node_id)).toEqual([fake.nodeId('a')]);
    expect((await a.list_peers())[0]!.address).toBe(`/ip4/127.0.0.1/tcp/8228/p2p/${peerIdOf(fake.nodeId('b'))}`);
  });
  it('connect_peer rejects a bad address and a dial to self', async () => {
    const { fake, a } = pair();
    await expect(a.connect_peer({ address: fake.nodeId('b') })).rejects.toThrow(FnnRpcError);
    await expect(a.connect_peer({ address: addr(fake, 'a') })).rejects.toThrow(FnnRpcError);
  });

  it('open_channel answers a temporary id at once; the channel negotiates, then markReady funds it (live/open_channel.json)', async () => {
    expect((live('open_channel').response as { temporary_channel_id: string }).temporary_channel_id).toMatch(/^0x[0-9a-f]{64}$/);
    const { fake, a, b } = pair();
    await a.connect_peer({ address: addr(fake, 'b') });
    const { temporary_channel_id } = await a.open_channel({ node_id: fake.nodeId('b'), funding_amount: 2 * FIVE.amount });
    expect(await a.list_channels()).toMatchObject([{ channel_id: temporary_channel_id, state: 'NegotiatingFunding', channel_outpoint: null, funding_tx: null, local_balance: 0 }]);
    expect((await a.node_info()).channel_count).toBe(1); // live/node_info.json `more`: counted while negotiating
    const id = fake.markReady(temporary_channel_id, { channel_id: `0x${'ab'.repeat(32)}`, outpoint: `0x${'cd'.repeat(32)}00000000` });
    const [c] = await a.list_channels();
    expect(c).toMatchObject({ channel_id: id, state: 'ChannelReady', funding_tx: `0x${'cd'.repeat(32)}`, local_balance: FIVE.amount });
    expect(await b.list_channels()).toMatchObject([{ channel_id: id, state: 'ChannelReady', local_balance: 0, remote_balance: FIVE.amount }]);
    expect(() => fake.markReady(temporary_channel_id)).toThrow(FnnRpcError);
  });
  it('open_channel below the minimum or to a peer that is not connected is an RPC error (live/open_channel.json `more`)', async () => {
    expect((live('open_channel').more[0]!.error as { code: number }).code).toBe(-32000);
    const { fake, a } = pair();
    await expect(a.open_channel({ node_id: fake.nodeId('b'), funding_amount: 2 * FIVE.amount })).rejects.toThrow(FnnRpcError);
    await a.connect_peer({ address: addr(fake, 'b') });
    await expect(a.open_channel({ node_id: fake.nodeId('b'), funding_amount: FIVE.amount - 1 })).rejects.toThrow(FnnRpcError);
  });
  it('the opener sets its own side fee; the acceptor keeps its default', async () => {
    const { fake, a, b } = pair();
    await a.connect_peer({ address: addr(fake, 'b') });
    const { temporary_channel_id } = await a.open_channel({ node_id: fake.nodeId('b'), funding_amount: FIVE.amount, tlc_fee_proportional_millionths: 50_000 });
    fake.markReady(temporary_channel_id);
    expect((await a.list_channels())[0]!.tlc_fee_proportional_millionths).toBe(50_000);
    expect((await b.list_channels())[0]!.tlc_fee_proportional_millionths).toBe(1000);
  });

  it('connect_peer by node id alone is refused until an address for that peer is known (live nodes announce none)', async () => {
    const { fake, a, b } = pair();
    await expect(a.connect_peer({ node_id: fake.nodeId('b') })).rejects.toThrow(FnnRpcError);
    expect(await a.list_peers()).toEqual([]);
    await a.connect_peer({ address: addr(fake, 'b') });
    await expect(b.connect_peer({ node_id: fake.nodeId('a') })).resolves.toBeUndefined(); // known now: the link exists
  });
  it('a dial to an unknown or unreachable peer id resolves without connecting, like the live node', async () => {
    const fake = new FakeFnn();
    const a = fake.addNode('a');
    fake.addNode('b', { unreachable: true });
    await a.connect_peer({ address: addr(fake, 'b') });
    await a.connect_peer({ address: `/ip4/10.0.0.2/tcp/8228/p2p/${peerIdOf(`0x02${'11'.repeat(32)}`)}` });
    expect(await a.list_peers()).toEqual([]);
  });
  it('deferConnections: the peer is listed, and a channel can be opened, only after connectPending', async () => {
    const { fake, a, b } = pair({ deferConnections: true });
    await a.connect_peer({ address: addr(fake, 'b') });
    expect(await a.list_peers()).toEqual([]);
    await expect(a.open_channel({ node_id: fake.nodeId('b'), funding_amount: 2 * FIVE.amount })).rejects.toThrow(FnnRpcError);
    fake.connectPending();
    expect((await a.list_peers()).map((p) => p.node_id)).toEqual([fake.nodeId('b')]);
    expect((await b.list_peers()).map((p) => p.node_id)).toEqual([fake.nodeId('a')]);
    await expect(a.open_channel({ node_id: fake.nodeId('b'), funding_amount: 2 * FIVE.amount })).resolves.toBeDefined();
  });

  it('list_channels: the acceptor sees the incoming request only with only_pending; the opener without flags (live/list_channels.json `more`)', async () => {
    const { fake, a, b } = pair();
    await a.connect_peer({ address: addr(fake, 'b') });
    await a.open_channel({ node_id: fake.nodeId('b'), funding_amount: FIVE.amount });
    expect(await b.list_channels()).toEqual([]);
    expect(await b.list_channels({ include_closed: true })).toEqual([]);
    expect(await b.list_channels({ only_pending: true })).toMatchObject([{ state: 'NegotiatingFunding', enabled: false }]);
    expect((await b.node_info()).channel_count).toBe(0);
    expect(await a.list_channels({ only_pending: true })).toHaveLength(1);
    expect(await a.list_channels({ include_closed: true })).toHaveLength(1);
  });
  it('list_channels: only_pending with include_closed is an RPC error -32000 (docs/modules/fnn.md)', async () => {
    const { a } = pair();
    const e = await a.list_channels({ only_pending: true, include_closed: true }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FnnRpcError);
    expect((e as FnnRpcError).code).toBe(-32000);
  });
  it('failOpens leaves a Closed record, hidden without flags and shown only with only_pending (live/list_channels.json)', async () => {
    const { fake, a, b } = pair({ failOpens: true });
    await a.connect_peer({ address: addr(fake, 'b') });
    await a.open_channel({ node_id: fake.nodeId('b'), funding_amount: FIVE.amount });
    expect(await a.list_channels()).toEqual([]);
    expect((await a.node_info()).channel_count).toBe(0);
    expect(await a.list_channels({ include_closed: true })).toEqual([]); // the node lists aborted opens only with only_pending
    expect(await a.list_channels({ only_pending: true })).toMatchObject([
      { state: 'Closed', enabled: false, is_public: false, local_balance: FIVE.amount, tlc_fee_proportional_millionths: 0 },
    ]);
    expect(await b.list_channels({ only_pending: true })).toEqual([]);
  });
  it('the acceptor lists a request it has not accepted as not public with fee 0 (live/list_channels.json)', async () => {
    const { fake, a, b } = pair();
    await a.connect_peer({ address: addr(fake, 'b') });
    await a.open_channel({ node_id: fake.nodeId('b'), funding_amount: FIVE.amount, tlc_fee_proportional_millionths: 50_000 });
    expect(await b.list_channels({ only_pending: true })).toMatchObject([{ is_public: false, enabled: false, tlc_fee_proportional_millionths: 0 }]);
    expect(await a.list_channels()).toMatchObject([{ is_public: true, tlc_fee_proportional_millionths: 50_000 }]);
  });
  it('accept_channel answers like the live node to an id it does not know (it accepts on its own, live/accept_channel.json)', async () => {
    const { a } = pair();
    await expect(a.accept_channel({ temporary_channel_id: `0x${'ab'.repeat(32)}`, funding_amount: FIVE.amount })).rejects.toThrow(/No channel with temp id/);
  });
  it('a negotiating channel carries no payment', async () => {
    const { fake, a, b } = pair();
    await a.connect_peer({ address: addr(fake, 'b') });
    await a.open_channel({ node_id: fake.nodeId('b'), funding_amount: FIVE.amount });
    const i = await b.new_invoice({ amount: 1000, currency: 'Fibt', hash_algorithm: 'sha256' });
    await expect(a.send_payment({ invoice: i.invoice_address, max_fee_amount: 10 })).rejects.toThrow(FnnRpcError);
  });
});

// The texts of the errors are the live ones: the same message as in the recorded fixtures, with the hash and amounts normalised.
describe('FakeFnn error texts equal the live fixtures', () => {
  const live = (name: string): string[] => {
    const f = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', 'live', `${name}.json`), 'utf8')) as { error?: { message: string }; more: { error?: { message: string } }[] };
    return [f, ...f.more].flatMap((x) => (x.error ? [x.error.message] : []));
  };
  const norm = (m: string) => m.replace(/Hash256\(0x[0-9a-f]+\)/g, 'Hash256(H)').replace(/\d+/g, 'N');
  const liveTexts = (name: string) => new Set(live(name).map(norm));
  const message = async (p: Promise<unknown>) => (await p.then(() => '', (e: unknown) => (e as Error).message)).replace(/^fnn rpc error -?\d+: /, '');

  it('unknown hash, repeated hash, no path, insufficient balance, unknown temporary channel id', async () => {
    const { fake, artist, worker, hub } = net();
    const i = await inv(worker);
    expect(liveTexts('get_payment')).toContain(norm(await message(artist.get_payment(i.payment_hash))));
    await pay(artist, i.invoice_address);
    fake.settle(i.payment_hash); // the live repeat answer carries the status Success
    expect(liveTexts('send_payment')).toContain(norm(await message(pay(artist, i.invoice_address))));
    const j = await inv(worker);
    expect(liveTexts('send_payment')).toContain(norm(await message(artist.send_payment({ invoice: j.invoice_address, max_fee_amount: 10 ** 9 }))));
    expect(liveTexts('accept_channel')).toContain(norm(await message(hub.accept_channel({ temporary_channel_id: `0x${'ab'.repeat(32)}`, funding_amount: 10 ** 10 }))));
    const lone = new FakeFnn(), a = lone.addNode('a'), b = lone.addNode('b');
    const k = await b.new_invoice({ amount: 15_000_000, currency: 'Fibt', hash_algorithm: 'sha256' });
    expect(liveTexts('send_payment')).toContain(norm(await message(a.send_payment({ invoice: k.invoice_address, max_fee_amount: 750_000 }))));
  });
});

describe('FakeFnn singleCell', () => {
  it('a cell held by an accepted channel is busy too: the acceptor cannot fund its own open meanwhile', async () => {
    const fake = new FakeFnn({ singleCell: true });
    const [artist, hub] = ['artist', 'hub', 'w1'].map((r) => fake.addNode(r));
    const dial = (n: Fnn, to: string) => n.connect_peer({ address: `/ip4/10.0.0.1/tcp/1/p2p/${peerIdOf(fake.nodeId(to))}` });
    await dial(artist!, 'hub');
    await dial(hub!, 'w1');
    await artist!.open_channel({ node_id: fake.nodeId('hub'), funding_amount: 300 * 100_000_000 }); // the hub accepts: its cell is held
    await hub!.open_channel({ node_id: fake.nodeId('w1'), funding_amount: 300 * 100_000_000 });
    expect(fake.channels.map((c) => c.state)).toEqual(['NegotiatingFunding', 'Closed']);
  });
});
