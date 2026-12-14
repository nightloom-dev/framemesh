import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FnnRpcError } from './errors.ts';
import { pubkeyOnWire, readHash, readNodeId, readQuantity, writeQuantity } from './hex.ts';
import type { Fnn, Invoice, Payment, WireChannel, WireInvoice, WirePayment } from './types.ts';

// Test-only: serves a typed node (a FakeFnn node) as fnn v0.10.1 JSON-RPC, the inverse of the client's codec.
// Only the methods the coordinator and the worker call; any other method answers "method not found".

const q = (n: number) => writeQuantity(n, 'quantity');
const SIGNATURE = 'fake';

function wireInvoice(i: Invoice): WireInvoice {
  const attrs: Record<string, unknown>[] = [{ hash_algorithm: i.hash_algorithm }];
  if (i.description !== null) attrs.push({ description: i.description });
  if (i.payee_node_id !== null) attrs.push({ payee_public_key: pubkeyOnWire(i.payee_node_id) });
  if (i.expiry_seconds !== null) attrs.push({ expiry_time: q(i.expiry_seconds) });
  return {
    currency: i.currency, amount: i.amount === null ? null : q(i.amount),
    ...(i.signed ? { signature: SIGNATURE } : {}), data: { timestamp: q(i.created_at_ms), payment_hash: i.payment_hash, attrs },
  } as WireInvoice;
}

const wirePayment = (p: Payment): WirePayment => ({
  payment_hash: p.payment_hash, payment_preimage: p.preimage, status: p.status, created_at: q(p.created_at),
  last_updated_at: q(p.last_updated_at), failed_error: p.failed_error, fee: q(p.fee),
});

/** One JSON-RPC call against a typed node; `params` is the request's `params` array. */
export async function callFnn(node: Fnn, method: string, params: unknown[]): Promise<unknown> {
  const p = (params[0] ?? {}) as Record<string, string>;
  switch (method) {
    case 'node_info': {
      const n = await node.node_info();
      return {
        version: n.version, pubkey: pubkeyOnWire(n.node_id), addresses: n.addresses, chain_hash: n.chain_hash,
        tlc_fee_proportional_millionths: q(n.tlc_fee_proportional_millionths), channel_count: q(n.channel_count), peers_count: q(n.peers_count),
      };
    }
    case 'list_peers':
      return { peers: (await node.list_peers()).map((x) => ({ pubkey: pubkeyOnWire(x.node_id), address: x.address })) };
    case 'list_channels': {
      const channels: WireChannel[] = (await node.list_channels(p.pubkey ? { node_id: readNodeId(p.pubkey, 'pubkey') } : {})).map((c) => ({
        channel_id: c.channel_id, pubkey: pubkeyOnWire(c.peer_node_id), is_public: c.is_public, enabled: c.enabled,
        channel_outpoint: c.channel_outpoint, state: { state_name: c.state }, local_balance: q(c.local_balance),
        remote_balance: q(c.remote_balance), offered_tlc_balance: q(c.offered_tlc_balance), received_tlc_balance: q(c.received_tlc_balance),
        tlc_fee_proportional_millionths: q(c.tlc_fee_proportional_millionths),
      }));
      return { channels };
    }
    case 'new_invoice': {
      const hash_algorithm = p.hash_algorithm as 'sha256' | 'ckb_hash' | undefined;
      const inv = await node.new_invoice({
        amount: Number(readQuantity(p.amount, 'amount')), currency: p.currency as 'Fibt', description: p.description,
        payment_preimage: p.payment_preimage === undefined ? undefined : readHash(p.payment_preimage, 'payment_preimage'),
        hash_algorithm, expiry_seconds: p.expiry === undefined ? undefined : Number(readQuantity(p.expiry, 'expiry')),
      });
      return { invoice_address: inv.invoice_address, invoice: wireInvoice(inv) };
    }
    case 'parse_invoice':
      return { invoice: wireInvoice(await node.parse_invoice(p.invoice!)) };
    case 'send_payment':
      return wirePayment(await node.send_payment({
        invoice: p.invoice!, max_fee_amount: Number(readQuantity(p.max_fee_amount, 'max_fee_amount')),
        ...(p.max_fee_rate === undefined ? {} : { max_fee_rate: Number(readQuantity(p.max_fee_rate, 'max_fee_rate')) }),
        ...(p.timeout === undefined ? {} : { timeout_seconds: Number(readQuantity(p.timeout, 'timeout')) }),
      }));
    case 'get_payment':
      return wirePayment(await node.get_payment(readHash(p.payment_hash, 'payment_hash')));
    default:
      throw new FnnRpcError(-32601, 'method not found');
  }
}


/** JSON-RPC over HTTP on 127.0.0.1 for `node`; `port` 0 = any free port. */
export async function serveFnn(node: Fnn, port = 0): Promise<{ url: string; server: Server; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      let id: unknown = null;
      const send = (body: object) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
      try {
        const call = JSON.parse(Buffer.concat(chunks).toString()) as { id: unknown; method: string; params?: unknown[] };
        id = call.id;
        send({ result: await callFnn(node, call.method, call.params ?? []) });
      } catch (e) {
        send({ error: { code: e instanceof FnnRpcError ? e.code : -32000, message: e instanceof FnnRpcError ? e.message.replace(/^fnn rpc error -?\d+: /, '') : e instanceof Error ? e.message : 'error' } });
      }
    });
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r()));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    server,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
