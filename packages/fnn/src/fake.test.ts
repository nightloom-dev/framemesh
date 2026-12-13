import { hexToBytes, sha256 } from '@framemesh/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FnnRangeError, FnnRpcError, FnnShapeError, paidPreimage } from './index.ts';
import type { Fnn } from './index.ts';
import { FakeFnn } from './fixtures.ts';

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
    // default rate: 10_000 x 5 / 1000 = 50 < 500, whatever the amount limit
    await expect(artist.send_payment({ invoice: i.invoice_address, max_fee_amount: 10 ** 9 })).rejects.toThrow(/fee 500 above the limit 50/);
    // rate ok (50 -> 500), amount limit 499 too low
    await expect(artist.send_payment({ invoice: i.invoice_address, max_fee_amount: 499, max_fee_rate: 50 })).rejects.toThrow(/limit 499/);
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
    await expect(pay(a, i2.invoice_address)).rejects.toThrow(/insufficient balance/);
    fake.fail(i1.payment_hash);
    expect(fake.balance('a', ch)).toBe(15_000);
    await pay(a, i2.invoice_address);
    fake.settle(i2.payment_hash);
    expect([fake.balance('a', ch), fake.balance('b', ch)]).toEqual([5_000, 10_000]);
  });

  it('checks the hub side of the second hop: payer has enough, hub channel to the worker does not', async () => {
    const { artist, worker } = net({}, { ah: 1_000_000, hw: 9_000 });
    const i = await inv(worker);
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/insufficient balance/);
  });

  it('a disabled channel does not route', async () => {
    const { artist, hub, worker } = net();
    const [c] = await hub.list_channels();
    await hub.update_channel({ channel_id: c!.channel_id, enabled: false });
    const i = await inv(worker);
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/no route|insufficient/);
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
    await expect(pay(artist, i.invoice_address)).rejects.toThrow(/no route/);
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
    await expect(pay(artist, i2.invoice_address)).rejects.toThrow(/insufficient balance/);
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
