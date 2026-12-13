// Live probe of fnn v0.10.1 on the CKB test network, stage 1 (no coins). NOT part of `npm test`.
// Usage: node packages/fnn/scripts/record-live.ts --no-coins <nodes-dir>
// Env: FNN_ARTIST_RPC, FNN_HUB_RPC, FNN_W1_RPC (node URLs), CKB_RPC_URL (test network indexer, one read-only call per node).
// <nodes-dir> holds artist/ hub/ w1/ with their fnn.log. The guard (guard.ts) refuses to run unless every node has
// no ready or funded channel and its funding lock holds less than the 100 CKB minimum channel amount.
// Drives the nodes through the typed client; a recording `fetch` keeps the raw request params and the raw result or
// error of every call, and writes them, masked, to packages/fnn/fixtures/live/<method>.json.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bytesToHex, sha256 } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { checkFixture } from '../src/fixtures.ts';
import { createFnn, createRpc, FnnRpcError, FNN_METHODS, type Fnn, type FnnMethod } from '../src/index.ts';
import { assertNoCoins, readNode } from './guard.ts';

const [mode, nodesDir = ''] = process.argv.slice(2);
if (!nodesDir) throw new Error('usage: record-live.ts --no-coins <nodes-dir>');
const NAMES = ['artist', 'hub', 'w1'] as const;
type Name = (typeof NAMES)[number];
const URLS = Object.fromEntries(NAMES.map((n) => {
  const v = process.env[`FNN_${n.toUpperCase()}_RPC`];
  if (!v) throw new Error(`FNN_${n.toUpperCase()}_RPC is not set`);
  return [n, v];
})) as Record<Name, string>;
const date = new Date().toISOString().slice(0, 10);
const source = `recorded from a live fnn v0.10.1 node on the CKB test network (Pudge), ${date}; identity values masked, format preserved`;

// ---- masking: identity values (keys, peer ids, hashes, signatures, invoices, addresses) never reach the repo.
// Each token keeps its length, prefix, charset and letter case; the rest becomes a two-character repeating
// pattern chosen per distinct real value, so equal values stay equal and different values stay different.
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const seen = new Map<string, number>();
function fill(len: number, id: number, set: string): string {
  const a = set[id % set.length]!, b = set[Math.floor(id / set.length) % set.length]!;
  return Array.from({ length: len }, (_, i) => (i % 2 === 0 ? a : b)).join('');
}
const TOKEN = /(fib[tbd]\d*1)([a-z0-9]{40,})|(ck[tb]1)([a-z0-9]{40,})|(Qm|12D3Koo)([1-9A-HJ-NP-Za-km-z]{44})|\b(0x)?([0-9a-fA-F]{16,})\b/g;
function maskString(s: string): string {
  return s.replace(TOKEN, (m, h1, b1, h2, b2, h3, b3, h4, b4) => {
    const key = m.toLowerCase().replace(/^0x/, '');
    if (!seen.has(key)) seen.set(key, seen.size);
    const id = seen.get(key)!;
    if (h1 !== undefined) return h1 + fill(b1.length, id, BECH);
    if (h2 !== undefined) return h2 + fill(b2.length, id, BECH);
    if (h3 !== undefined) return h3 + fill(b3.length, id, B58);
    const keep = h4 === undefined && b4.length === 66 && /^0[23]/.test(b4) ? b4.slice(0, 2) : ''; // compressed node public key
    const body = b4.slice(keep.length);
    const set = body === body.toUpperCase() && /[A-F]/.test(body) ? '0123456789ABCDEF' : '0123456789abcdef';
    return (h4 ?? '') + keep + fill(body.length, id, set);
  });
}
function mask(v: unknown): unknown {
  if (typeof v === 'string') return maskString(v);
  if (Array.isArray(v)) return v.map(mask);
  if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x)]));
  return v;
}

interface Call { node: Name; method: string; request: unknown; response?: unknown; error?: unknown }
const calls: Call[] = [];

const recording = (name: Name): typeof fetch =>
  async (url, init) => {
    const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    const res = await fetch(url, init);
    const out = JSON.parse(await res.clone().text()) as { result?: unknown; error?: unknown };
    calls.push({
      node: name, method: body.method, request: body.params[0] ?? {},
      ...(out.error !== undefined ? { error: out.error } : { response: out.result ?? null }),
    });
    return res;
  };
const node = (name: Name): Fnn => createFnn(URLS[name], { fetch: recording(name) });

// The listen address (with the peer id) is public data; the node prints it once at start.
function listenAddr(name: Name): string {
  const log = readFileSync(join(nodesDir, name, 'fnn.log'), 'utf8').replace(new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g'), '');
  const m = /(\/ip4\/127\.0\.0\.1\/tcp\/\d+\/p2p\/Qm\w+)/.exec(log);
  if (!m?.[1]) throw new Error(`no listen address in ${name} log`);
  return m[1];
}

const artist = node('artist');
const hub = node('hub');
const w1 = node('w1');
const typed: Record<Name, Fnn> = { artist, hub, w1 };
// Raw calls (not recorded as fixtures): used for what the typed client does not cover.
const raw = (n: Name) => createRpc(URLS[n]);
const rawRecorded = (n: Name) => createRpc(URLS[n], { fetch: recording(n) }); // same, but the answer is kept

// ---- guard: refuse on any doubt before anything that could open a channel or pay; run again right before each such step
const guard = async () => {
  const nodes = Object.fromEntries(await Promise.all(NAMES.map(async (n) => [n, { fnn: typed[n], ...readNode(await raw(n)('node_info', null)) }])));
  await assertNoCoins({ mode, nodes, ckbRpcUrl: process.env.CKB_RPC_URL });
};
const before = calls.length;
await guard();
calls.length = before;

// The call may fail or succeed: both are recorded; only RPC errors are swallowed.
const expectRpcError = async (p: Promise<unknown>) => {
  try { console.log('ok', JSON.stringify(await p).slice(0, 300)); } catch (e) { if (!(e instanceof FnnRpcError)) throw e; console.log('rpc error', e.message.slice(0, 300)); }
};

await artist.node_info(); await hub.node_info(); await w1.node_info();
// Clean "before": drop the links between our own nodes (raw call, not part of the typed client).
const pk = async (n: Name) => ((await raw(n)('node_info', null)) as { pubkey: string }).pubkey;
await raw('artist')('disconnect_peer', { pubkey: await pk('hub') });
await raw('hub')('disconnect_peer', { pubkey: await pk('w1') });
await new Promise((r) => setTimeout(r, 2000));
await artist.list_peers();
await artist.connect_peer({ address: listenAddr('hub') });
await hub.connect_peer({ address: listenAddr('w1') });
await new Promise((r) => setTimeout(r, 2000));
await artist.list_peers(); await hub.list_peers(); await w1.list_peers();
await artist.list_channels(); await hub.list_channels({ include_closed: true });

const preimage = new Uint8Array(randomBytes(32)); // throwaway: this invoice is never paid
const hash = await sha256(preimage);
const inv = await w1.new_invoice({
  amount: 15_000_000, currency: 'Fibt', description: 'probe', payment_preimage: bytesToHex(preimage),
  hash_algorithm: 'sha256', expiry_seconds: 3600,
});
await artist.parse_invoice(inv.invoice_address);
await expectRpcError(artist.get_payment(bytesToHex(new Uint8Array(randomBytes(32)))));
{ const n = calls.length; await guard(); calls.length = n; }
await expectRpcError(artist.send_payment({ invoice: inv.invoice_address, max_fee_amount: 750_000 }));
await new Promise((r) => setTimeout(r, 3000));
await expectRpcError(artist.get_payment(hash as Hex));
const hubInfo = await hub.node_info();
{ const n = calls.length; await guard(); calls.length = n; }
await expectRpcError(artist.open_channel({ node_id: hubInfo.node_id, funding_amount: 100_000_000 })); // below the 100 CKB minimum
const opened = (await artist.open_channel({ node_id: hubInfo.node_id, funding_amount: 10_000_000_000 })).temporary_channel_id; // with no coins this does NOT fail: a pending channel appears
// While it is negotiating: what the opener lists and counts, and what the acceptor sees.
await artist.list_channels(); await artist.node_info(); await artist.list_channels({ only_pending: true });
await hub.list_channels({ only_pending: true });
// Leave nothing behind: abandon our channel; the acceptor drops a peer's pending inbound requests on disconnect.
await rawRecorded('artist')('abandon_channel', { channel_id: opened });
await raw('hub')('disconnect_peer', { pubkey: await pk('artist') });
await new Promise((r) => setTimeout(r, 2000));
await raw('artist')('connect_peer', { address: listenAddr('hub') });
for (const n of NAMES) {
  const { channels } = (await raw(n)('list_channels', { only_pending: true })) as { channels: unknown[] };
  console.log(`only_pending entries on ${n}: ${channels.length}`);
}

// ---- write fixtures: first successful call of a method is the main sample; the rest go to `more`
const dir = join(import.meta.dirname, '..', 'fixtures', 'live');
mkdirSync(dir, { recursive: true });
for (const method of FNN_METHODS as readonly FnnMethod[]) {
  const mine = calls.filter((c) => c.method === method);
  if (mine.length === 0) continue;
  const ok = mine.find((c) => c.error === undefined);
  const main = ok ?? mine[0]!;
  const file = mask({
    _source: source,
    node: main.node,
    request: main.request,
    ...(ok ? { response: ok.response } : { error: main.error }),
    more: mine.filter((c) => c !== main).map(({ node, request, response, error }) => ({
      node, request, ...(error !== undefined ? { error } : { response }),
    })),
  }) as { response?: unknown; request: unknown };
  if (ok) checkFixture(method, file as never);
  writeFileSync(join(dir, `${method}.json`), `${JSON.stringify(file, null, 2)}\n`);
}
const abandons = calls.filter((c) => c.method === 'abandon_channel');
if (abandons.length > 0) {
  // Not a method the typed client has: kept apart, outside the per-method decode test.
  const extra = join(dir, 'extra');
  mkdirSync(extra, { recursive: true });
  const first = abandons.find((c) => c.error === undefined) ?? abandons[0]!;
  writeFileSync(join(extra, 'abandon_channel.json'), `${JSON.stringify(mask({
    _source: source, node: first.node, request: first.request, ...(first.error === undefined ? { response: first.response } : { error: first.error }),
    more: abandons.filter((c) => c !== first).slice(0, 2).map(({ node, request, response, error }) => ({ node, request, ...(error !== undefined ? { error } : { response }) })),
  }), null, 2)}\n`);
}
console.log('recorded', [...new Set(calls.map((c) => c.method))].join(', '));
