import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { FnnRpcError } from './errors.ts';
import { pubkeyOnWire, readHash, readNodeId, readQuantity, writeQuantity } from './hex.ts';
import type { Fnn, Invoice, Payment, WireChannel, WireInvoice, WirePayment } from './types.ts';

// Test-only: serves a typed node (a FakeFnn node) as fnn v0.10.1 JSON-RPC, the inverse of the client's codec.
// Only the methods the coordinator and the worker call; any other method answers "method not found".
// Strictness. From the live fixtures (fixtures/live/): quantities are `0x` hex without leading zeros, hashes and
// preimages carry `0x`, pubkeys do not, an unknown payment is -32000. Assumptions where no fixture shows the node:
// unknown fields and extra params are -32602, POST only (405), batches and notifications are -32600 (not supported),
// body limit 64 KiB, hex digits of either case are read, quantities are written in lower case.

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

export class RpcFail extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
const invalid = (what: string): never => { throw new RpcFail(-32602, `invalid params: ${what}`); };

type Check = (v: unknown, name: string) => void;
const quantity: Check = (v, n) => { if (typeof v !== 'string' || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/.test(v)) invalid(`${n} is not a hex quantity`); };
const hash32: Check = (v, n) => { if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(v)) invalid(`${n} is not a 0x-prefixed 32-byte hash`); };
const pubkey: Check = (v, n) => { if (typeof v !== 'string' || !/^[0-9a-fA-F]{66}$/.test(v)) invalid(`${n} is not a 33-byte key without 0x`); };
const text: Check = (v, n) => { if (typeof v !== 'string') invalid(`${n} is not a string`); };
const bool: Check = (v, n) => { if (typeof v !== 'boolean') invalid(`${n} is not a boolean`); };
/** [field, check, required] */
const PARAMS: Record<string, [string, Check, boolean][] | null> = {
  node_info: null,
  list_peers: null,
  list_channels: [['pubkey', pubkey, false], ['include_closed', bool, false], ['only_pending', bool, false]],
  new_invoice: [['amount', quantity, true], ['currency', text, true], ['description', text, false], ['payment_preimage', hash32, false], ['hash_algorithm', text, false], ['expiry', quantity, false]],
  parse_invoice: [['invoice', text, true]],
  send_payment: [['invoice', text, true], ['max_fee_amount', quantity, true], ['max_fee_rate', quantity, false], ['timeout', quantity, false]],
  get_payment: [['payment_hash', hash32, true]],
};

/** Checks the params array of `method` and returns its single object (`{}` for none). */
function checkParams(method: string, params: unknown): Record<string, string> {
  const schema = PARAMS[method];
  if (schema === undefined) throw new RpcFail(-32601, 'method not found');
  if (params === undefined) params = [];
  if (!Array.isArray(params)) return invalid('params is not an array');
  if (schema === null) {
    if (params.length !== 0) invalid('the method takes no params');
    return {};
  }
  if (params.length !== 1 || typeof params[0] !== 'object' || params[0] === null || Array.isArray(params[0])) return invalid('one object expected');
  const p = params[0] as Record<string, unknown>;
  for (const k of Object.keys(p)) if (!schema.some(([f]) => f === k)) invalid(`unknown field ${k}`);
  for (const [f, check, required] of schema) {
    if (p[f] === undefined) {
      if (required) invalid(`${f} is missing`);
    } else check(p[f], f);
  }
  return p as Record<string, string>;
}

/** One JSON-RPC call against a typed node; `params` is the request's `params`. */
export async function callFnn(node: Fnn, method: string, params: unknown): Promise<unknown> {
  const p = checkParams(method, params) as Record<string, unknown> as Record<string, string> & { include_closed?: boolean; only_pending?: boolean };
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
      const channels: WireChannel[] = (await node.list_channels({
        ...(p.pubkey ? { node_id: readNodeId(p.pubkey, 'pubkey') } : {}),
        ...(p.include_closed === undefined ? {} : { include_closed: p.include_closed }),
        ...(p.only_pending === undefined ? {} : { only_pending: p.only_pending }),
      })).map((c) => ({
        channel_id: c.channel_id, pubkey: pubkeyOnWire(c.peer_node_id), is_public: c.is_public, enabled: c.enabled,
        channel_outpoint: c.channel_outpoint, state: { state_name: c.state }, local_balance: q(c.local_balance),
        remote_balance: q(c.remote_balance), offered_tlc_balance: q(c.offered_tlc_balance), received_tlc_balance: q(c.received_tlc_balance),
        tlc_fee_proportional_millionths: q(c.tlc_fee_proportional_millionths),
      }));
      return { channels };
    }
    case 'new_invoice': {
      const inv = await node.new_invoice({
        amount: Number(readQuantity(p.amount, 'amount')), currency: p.currency as 'Fibt', description: p.description,
        payment_preimage: p.payment_preimage === undefined ? undefined : readHash(p.payment_preimage, 'payment_preimage'),
        hash_algorithm: p.hash_algorithm as 'sha256' | 'ckb_hash' | undefined,
        expiry_seconds: p.expiry === undefined ? undefined : Number(readQuantity(p.expiry, 'expiry')),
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
    default:
      return wirePayment(await node.get_payment(readHash(p.payment_hash!, 'payment_hash')));
  }
}

const MAX_BODY = 64 * 1024;

/** JSON-RPC 2.0 over HTTP on 127.0.0.1 for `node`; `port` 0 = any free port. */
export async function serveFnn(node: Fnn, port = 0): Promise<{ url: string; server: Server; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    if (req.method !== 'POST') return void res.writeHead(405, { Allow: 'POST' }).end();
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', async () => {
      let id: unknown = null;
      const send = (body: object) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
      const fail = (code: number, message: string) => send({ error: { code, message } });
      if (size > MAX_BODY) return fail(-32600, 'request too large');
      let call: unknown;
      try {
        call = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        return fail(-32700, 'parse error');
      }
      const c = call as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
      if (typeof call !== 'object' || call === null || Array.isArray(call) || c.jsonrpc !== '2.0' || typeof c.method !== 'string' || c.id === undefined) {
        return fail(-32600, 'invalid request');
      }
      id = c.id;
      try {
        send({ result: await callFnn(node, c.method, c.params) });
      } catch (e) {
        if (e instanceof RpcFail) fail(e.code, e.message);
        else fail(-32000, e instanceof FnnRpcError ? e.message.replace(/^fnn rpc error -?\d+: /, '') : e instanceof Error ? e.message : 'error');
      }
    });
  });
  // a taken port is a rejection, not an uncaught error
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    server,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
