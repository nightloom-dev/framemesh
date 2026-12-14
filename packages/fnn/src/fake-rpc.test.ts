import { afterEach, describe, expect, it } from 'vitest';
import { bytesToHex } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { createFnn, paidPreimage } from './index.ts';
import { FakeFnn, serveFnn } from './fixtures.ts';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(closers.splice(0).map((c) => c())); });

describe('serveFnn: a fake node over JSON-RPC, read by the real client', () => {
  it('node_info, list_channels, invoice, payment through a hop, get_payment, errors', async () => {
    const fake = new FakeFnn({ autoSettle: true });
    const nodes = { artist: fake.addNode('artist'), hub: fake.addNode('hub', { fee_ppm: 50_000 }), w1: fake.addNode('w1') };
    const ch = fake.addChannel('artist', 'hub', { a: 1_000_000, b: 0 });
    fake.addChannel('hub', 'w1', { a: 1_000_000, b: 0 });
    const clients = {} as Record<keyof typeof nodes, ReturnType<typeof createFnn>>;
    for (const [name, node] of Object.entries(nodes)) {
      const s = await serveFnn(node);
      closers.push(s.close);
      clients[name as keyof typeof nodes] = createFnn(s.url);
    }
    expect((await clients.w1.node_info()).node_id).toBe(fake.nodeId('w1'));
    const listed = await clients.artist.list_channels();
    expect(listed).toMatchObject([{ channel_id: ch, state: 'ChannelReady', local_balance: 1_000_000, peer_node_id: fake.nodeId('hub') }]);
    expect((await clients.hub.list_peers()).map((p) => p.node_id).sort()).toEqual([fake.nodeId('artist'), fake.nodeId('w1')].sort());

    const preimage = `0x${bytesToHex(new Uint8Array(32).fill(7)).slice(2)}` as Hex;
    const inv = await clients.w1.new_invoice({ amount: 100_000, currency: 'Fibt', payment_preimage: preimage, hash_algorithm: 'sha256', description: 'frame' });
    const parsed = await clients.artist.parse_invoice(inv.invoice_address);
    expect(parsed).toMatchObject({ payment_hash: inv.payment_hash, amount: 100_000, payee_node_id: fake.nodeId('w1'), description: 'frame', signed: true });

    await clients.artist.send_payment({ invoice: inv.invoice_address, max_fee_amount: 6_000, max_fee_rate: 100 });
    const paid = await clients.artist.get_payment(inv.payment_hash);
    expect(paid).toMatchObject({ status: 'Success', fee: 5_000 });
    expect(paidPreimage(paid)).toBe(preimage);

    await expect(clients.artist.parse_invoice('nope')).rejects.toThrow(/invoice is invalid/);
    await expect(clients.artist.connect_peer({ address: 'x' })).rejects.toThrow(/method not found/);
  });
});
