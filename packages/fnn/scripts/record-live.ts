// Live probe of fnn v0.10.1 on the CKB test network. NOT part of `npm test`.
// Usage: node packages/fnn/scripts/record-live.ts --no-coins <nodes-dir>   (stage 1: nodes without coins)
//        node packages/fnn/scripts/record-live.ts --pay <nodes-dir>        (stage 2: funded nodes, ready channels artist->hub, hub->w1;
//                                                                           sends test payments, merges into the stage 1 fixtures)
// Env: FNN_ARTIST_RPC, FNN_HUB_RPC, FNN_W1_RPC (node URLs), CKB_RPC_URL (test network indexer, one read-only call per node).
// <nodes-dir> holds artist/ hub/ w1/ with their fnn.log. The guard (guard.ts): --no-coins refuses to run unless every node has
// no ready or funded channel and its funding lock holds less than the 100 CKB minimum channel amount; --pay runs only
// when every node and CKB_RPC_URL are on Pudge. send_payment and open_channel run the guard first (`guarded`).
// Drives the nodes through the typed client; a recording `fetch` keeps the raw request params and the raw result or
// error of every call, and writes them, masked, to packages/fnn/fixtures/live/<method>.json.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bytesToHex, sha256 } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { checkFixture } from '../src/fixtures.ts';
import { createFnn, createRpc, FnnRpcError, FNN_METHODS, isChannelReady, type Fnn, type FnnMethod } from '../src/index.ts';
import { createMasker } from './mask.ts';
import { assertNoCoins, assertPudge, guarded, NO_COINS_MODE, PAY_MODE, readNode } from './guard.ts';

const [mode, nodesDir = ''] = process.argv.slice(2);
if (!nodesDir || (mode !== NO_COINS_MODE && mode !== PAY_MODE)) throw new Error(`usage: record-live.ts ${NO_COINS_MODE}|${PAY_MODE} <nodes-dir>`);
const NAMES = ['artist', 'hub', 'w1'] as const;
type Name = (typeof NAMES)[number];
const URLS = Object.fromEntries(NAMES.map((n) => {
  const v = process.env[`FNN_${n.toUpperCase()}_RPC`];
  if (!v) throw new Error(`FNN_${n.toUpperCase()}_RPC is not set`);
  return [n, v];
})) as Record<Name, string>;
const date = new Date().toISOString().slice(0, 10);
const source = `recorded from a live fnn v0.10.1 node on the CKB test network (Pudge), ${date}; identity values masked, format preserved`;

// ---- masking (mask.ts): identity values never reach the repo; numbering continues after the committed fixtures.
const dir = join(import.meta.dirname, '..', 'fixtures', 'live');
const files = existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json')) : [];
const bootnodeIps = readFileSync(join(nodesDir, 'artist', 'config.yml'), 'utf8').split('\n')
  .filter((l) => /^\s*- "\/ip4\//.test(l)).flatMap((l) => /\/ip4\/([\d.]+)\//.exec(l)?.[1] ?? []); // bootnode_addrs of the release config: public
const { mask } = createMasker({ existing: files.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))), keepIps: bootnodeIps });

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

// The guard's own reads: node_info and list_channels only, not recorded. Nothing that sends, opens or accepts is reachable from here.
const plain = Object.fromEntries(NAMES.map((n) => {
  const c = createFnn(URLS[n]);
  return [n, { node_info: () => c.node_info(), list_channels: (r?: Parameters<Fnn['list_channels']>[0]) => c.list_channels(r) }];
})) as Record<Name, Pick<Fnn, 'node_info' | 'list_channels'>>;
// Raw calls (not recorded as fixtures): used for what the typed client does not cover.
const raw = (n: Name) => createRpc(URLS[n]);
const rawRecorded = (n: Name) => createRpc(URLS[n], { fetch: recording(n) }); // same, but the answer is kept

// ---- guard: refuse on any doubt before anything that could open a channel or pay; `guarded` runs it before each such call
const guard = async () => {
  const nodes = Object.fromEntries(await Promise.all(NAMES.map(async (n) => [n, { fnn: plain[n], ...readNode(await raw(n)('node_info', null)) }])));
  await (mode === PAY_MODE ? assertPudge : assertNoCoins)({ mode, nodes, ckbRpcUrl: process.env.CKB_RPC_URL });
};
await guard();
const typed = Object.fromEntries(NAMES.map((n) => [n, guarded(node(n), guard)])) as Record<Name, Fnn>;
const { artist, hub, w1 } = typed;

// The call may fail or succeed: both are recorded; only RPC errors are swallowed.
const expectRpcError = async (p: Promise<unknown>) => {
  try { console.log('ok', JSON.stringify(await p).slice(0, 300)); } catch (e) { if (!(e instanceof FnnRpcError)) throw e; console.log('rpc error', e.message.slice(0, 300)); }
};

// Stage 2: the channels artist -> hub and hub -> w1 are ready (setup-channels / open_channel by hand); no coins are spent
// except the routing fee of one 10 CKB payment.
async function payFlow(): Promise<void> {
  const ids = Object.fromEntries(await Promise.all(NAMES.map(async (n) => [n, (await typed[n].node_info()).node_id]))) as Record<Name, Hex>;
  for (const [from, to] of [['artist', 'hub'], ['hub', 'w1']] as const) {
    if (!(await plain[from].list_channels({ node_id: ids[to] })).some(isChannelReady)) throw new Error(`no ready channel ${from} -> ${to}: open it first`);
  }
  for (const n of NAMES) { await typed[n].list_peers(); await typed[n].list_channels(); }
  // update_channel with the value it already has: records the answer without changing the channel.
  const hubChannel = (await plain.hub.list_channels({ node_id: ids.w1 })).find(isChannelReady)!;
  await hub.update_channel({ channel_id: hubChannel.channel_id, tlc_fee_proportional_millionths: hubChannel.tlc_fee_proportional_millionths });
  // accept_channel: a live node accepts on its own from 100 CKB, so there is never a pending request to accept: an unknown id.
  await expectRpcError(hub.accept_channel({ temporary_channel_id: bytesToHex(new Uint8Array(randomBytes(32))) as Hex, funding_amount: 10_000_000_000 }));
  const amount = 1_000_000_000; // 10 CKB; the Hub takes 5 %: 50 000 000
  const preimage = new Uint8Array(randomBytes(32));
  const hash = (await sha256(preimage)) as Hex;
  const inv = await w1.new_invoice({
    amount, currency: 'Fibt', description: 'probe', payment_preimage: bytesToHex(preimage), hash_algorithm: 'sha256', expiry_seconds: 3600,
  });
  await artist.parse_invoice(inv.invoice_address);
  const fee = Math.ceil(amount * 0.05);
  // SPEC 4.4 sends only max_fee_amount: the default max_fee_rate (5 = 0.5 %) rejects the 5 % hop; the session stays Failed.
  await expectRpcError(artist.send_payment({ invoice: inv.invoice_address, max_fee_amount: fee }));
  await expectRpcError(artist.get_payment(hash));
  // The same hash again after Failed, now with max_fee_rate 50 (5 %).
  console.log('paying', JSON.stringify(await artist.send_payment({ invoice: inv.invoice_address, max_fee_amount: fee, max_fee_rate: 50, timeout_seconds: 60 })).slice(0, 120));
  for (let i = 0; i < 60; i++) {
    const p = await artist.get_payment(hash);
    console.log(`get_payment ${i}: ${p.status} fee ${p.fee}`);
    if (p.status === 'Success' || p.status === 'Failed') break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  await expectRpcError(artist.send_payment({ invoice: inv.invoice_address, max_fee_amount: fee, max_fee_rate: 50 })); // after Success
  // The limits at their edges, on a new invoice: rate 49 (4.9 %) and rate 50 with one shannon too little are refused.
  const inv2 = await w1.new_invoice({ amount, currency: 'Fibt', description: 'probe', hash_algorithm: 'sha256', expiry_seconds: 3600 });
  await expectRpcError(artist.send_payment({ invoice: inv2.invoice_address, max_fee_amount: amount, max_fee_rate: 49 }));
  await expectRpcError(artist.send_payment({ invoice: inv2.invoice_address, max_fee_amount: fee - 1, max_fee_rate: 50 }));
  // An amount that is not a multiple of 20: the fee is the ceiling (1 000 000 001 -> 50 000 001); timeout_seconds 1 is accepted.
  const odd = await w1.new_invoice({ amount: amount + 1, currency: 'Fibt', description: 'probe', hash_algorithm: 'sha256', expiry_seconds: 3600 });
  await artist.send_payment({ invoice: odd.invoice_address, max_fee_amount: fee + 10, max_fee_rate: 50, timeout_seconds: 1 });
  for (let i = 0; i < 60; i++) {
    const p = await artist.get_payment(odd.payment_hash);
    console.log(`get_payment (odd) ${i}: ${p.status} fee ${p.fee}`);
    if (p.status === 'Success' || p.status === 'Failed') break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  for (const n of NAMES) await typed[n].list_channels(); // balances after the payment
  // Records left by failed opens (stage 1: abandoned, Closed), and the acceptor's pending requests.
  await artist.list_channels({ include_closed: true });
  await artist.list_channels({ only_pending: true });
  await hub.list_channels({ only_pending: true });
}

if (mode === NO_COINS_MODE) {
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
  await expectRpcError(artist.send_payment({ invoice: inv.invoice_address, max_fee_amount: 750_000 }));
  await new Promise((r) => setTimeout(r, 3000));
  await expectRpcError(artist.get_payment(hash as Hex));
  const hubInfo = await hub.node_info();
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
} else {
  await payFlow();
}

// ---- write fixtures: a successful call of a method is the main sample (--no-coins: the first, --pay: the latest); the rest go to `more`
mkdirSync(dir, { recursive: true });
interface Entry { node: string; request: unknown; response?: unknown; error?: unknown }
const entryOf = ({ node, request, response, error }: Call): Entry => ({ node, request, ...(error !== undefined ? { error } : { response }) });
for (const method of FNN_METHODS as readonly FnnMethod[]) {
  const mine = calls.filter((c) => c.method === method).map((c) => mask(entryOf(c)) as Entry);
  if (mine.length === 0) continue;
  const path = join(dir, `${method}.json`);
  // --pay adds to the stage 1 file: its answers stay (already masked), the new ones follow; the latest success is the main sample.
  const old = mode === PAY_MODE && existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Entry & { _source: string; more?: Entry[] })
    : undefined;
  const all: Entry[] = old ? [{ node: old.node, request: old.request, ...('error' in old ? { error: old.error } : { response: old.response }) }, ...(old.more ?? []), ...mine] : mine;
  const okOnes = all.filter((c) => c.error === undefined);
  // --no-coins: the first success; --pay adds richer answers (a ready channel, a paid payment): the latest success
  const main = (mode === PAY_MODE ? okOnes.at(-1) : okOnes[0]) ?? all[0]!;
  const file = {
    _source: old && !old._source.includes(date) ? `${old._source}; stage 2 added ${date}` : old?._source ?? source,
    ...main,
    more: all.filter((c) => c !== main),
  };
  if (main.error === undefined) checkFixture(method, file as never);
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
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
