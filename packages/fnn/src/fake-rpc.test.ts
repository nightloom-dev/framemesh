import { createServer } from 'node:net';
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

describe('serveFnn: strictness and list_channels filters', () => {
  async function rig() {
    const fake = new FakeFnn({ autoSettle: true });
    const a = fake.addNode('a');
    fake.addNode('b');
    fake.addChannel('a', 'b', { a: 1000, b: 0 });
    const s = await serveFnn(a);
    closers.push(s.close);
    const raw = async (body: string, init: RequestInit = {}) => {
      const r = await fetch(s.url, { method: 'POST', body, ...init });
      return { status: r.status, json: r.status === 200 ? ((await r.json()) as { id: unknown; result?: unknown; error?: { code: number } }) : null };
    };
    const call = (method: string, params: unknown, id: unknown = 1) => raw(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return { fake, client: createFnn(s.url), call, raw, url: s.url };
  }

  it('only_pending and include_closed reach the node: a ready channel is not pending', async () => {
    const r = await rig();
    expect(await r.client.list_channels({ only_pending: true })).toEqual([]);
    expect(await r.client.list_channels({ include_closed: true })).toHaveLength(1);
    expect(await r.client.list_channels({})).toHaveLength(1);
    expect((await r.call('list_channels', [{ only_pending: true, include_closed: true }])).json?.error?.code).toBe(-32000); // the node refuses both together
  });

  it('refuses what the real node would: bad hex forms, unknown fields, extra params (-32602)', async () => {
    const r = await rig();
    const code = async (method: string, params: unknown) => (await r.call(method, params)).json?.error?.code;
    const ok = { amount: '0x10', currency: 'Fibt', hash_algorithm: 'sha256' };
    expect(await code('new_invoice', [ok])).toBeUndefined();
    expect(await code('new_invoice', [{ ...ok, payment_preimage: `${'11'.repeat(32)}` }])).toBe(-32602); // no 0x
    expect(await code('new_invoice', [{ ...ok, amount: '0x010' }])).toBe(-32602); // leading zero
    expect(await code('new_invoice', [{ ...ok, amount: '16' }])).toBe(-32602);
    expect(await code('new_invoice', [{ ...ok, surprise: true }])).toBe(-32602);
    expect(await code('new_invoice', [{ currency: 'Fibt' }])).toBe(-32602); // amount missing
    expect(await code('new_invoice', [ok, ok])).toBe(-32602);
    expect(await code('new_invoice', ok)).toBe(-32602); // params must be an array
    expect(await code('node_info', [{}])).toBe(-32602);
    expect(await code('get_payment', [{ payment_hash: '0x12' }])).toBe(-32602);
    expect(await code('list_channels', [{ pubkey: `0x02${'ab'.repeat(32)}` }])).toBe(-32602); // pubkeys go without 0x
    expect(await code('list_channels', [{ only_pending: 'yes' }])).toBe(-32602);
    expect(await code('open_channel', [{}])).toBe(-32601);
  });

  it('JSON-RPC envelope: parse error -32700 with null id, invalid request -32600, POST only, size cap', async () => {
    const r = await rig();
    expect((await r.raw('{not json')).json).toMatchObject({ id: null, error: { code: -32700 } });
    expect((await r.raw(JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'node_info', params: [] }))).json?.error?.code).toBe(-32600);
    expect((await r.raw(JSON.stringify({ jsonrpc: '2.0', method: 'node_info', params: [] }))).json?.error?.code).toBe(-32600); // no id
    expect((await r.raw(JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'node_info' }]))).json?.error?.code).toBe(-32600); // batch
    expect((await r.raw('x'.repeat(70_000))).json?.error?.code).toBe(-32600);
    expect((await r.call('node_info', [], 'abc')).json).toMatchObject({ id: 'abc', result: { version: expect.any(String) } });
    expect((await r.raw('', { method: 'GET', body: undefined })).status).toBe(405);
  });
});

describe('serveFnn: a taken port', () => {
  it('rejects instead of raising an uncaught error', async () => {
    const taken = createServer();
    await new Promise<void>((r) => taken.listen(0, '127.0.0.1', () => r()));
    const port = (taken.address() as { port: number }).port;
    try {
      const fake = new FakeFnn();
      await expect(serveFnn(fake.addNode('a'), port)).rejects.toThrow(/EADDRINUSE/);
    } finally {
      await new Promise<void>((r) => taken.close(() => r()));
    }
  });
});
