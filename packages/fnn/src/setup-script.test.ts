import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { NodeRole } from '@framemesh/protocol';
import { describe, expect, it } from 'vitest';
import type { Fnn } from './index.ts';
import { peerIdOf } from './peerid.ts';
import { FakeFnn } from './fixtures.ts';
import { callFnn } from './fake-rpc.ts';

const CKB = 100_000_000;
const ROLES: NodeRole[] = ['artist', 'hub', 'w1', 'w2', 'w3'];
// Made-up identifiers, the shapes of a node's own error text.
const PEER = `Qm${'Zx'.repeat(22)}`;
const LEAK = `Hash256(0x${'1234abcd'.repeat(8)}) at /ip4/192.0.2.7/tcp/8228/p2p/${PEER} peer ${PEER}`;
const MASKED_SHAPES = /0x[0-9a-f]{16}|[0-9a-f]{40}|\/ip4\/|\/dns|\bQm[1-9A-Za-z]{44}/i;

/** A fake node over JSON-RPC that answers `failing` (role.method) with a node-style error carrying LEAK; the rest is the fake. */
function serve(node: Fnn, failing: string[], role: NodeRole): Promise<Server> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: unknown };
      const reply = (o: object) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, ...o }));
      if (failing.includes(`${role}.${method}`)) return reply({ error: { code: -32000, message: LEAK } });
      callFnn(node, method, params).then((result) => reply({ result }), (e: { code?: number; message: string }) => reply({ error: { code: e.code ?? -32000, message: e.message } }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

describe('scripts/setup-channels.ts: a node error never prints a hash, an id or an address', () => {
  const script = fileURLToPath(new URL('../scripts/setup-channels.ts', import.meta.url));
  async function run(failing: string[], preconnect = false, prepare?: (fake: FakeFnn) => void) {
    const fake = new FakeFnn();
    const nodes = Object.fromEntries(ROLES.map((r) => [r, fake.addNode(r)])) as Record<NodeRole, Fnn>;
    prepare?.(fake);
    // Every pair is already dialled: the setup skips connect_peer (the served fake has none) and goes to open_channel.
    if (preconnect) {
      for (const [from, to] of [['artist', 'hub'], ['hub', 'w1'], ['hub', 'w2'], ['hub', 'w3']] as const) {
        await nodes[from].connect_peer({ address: `/ip4/10.77.10.3/tcp/8228/p2p/${peerIdOf((await nodes[to].node_info()).node_id)}` });
      }
    }
    const servers = await Promise.all(ROLES.map((r) => serve(nodes[r], failing, r)));
    const env = {
      ...Object.fromEntries(ROLES.map((r, i) => [`FNN_${r.toUpperCase()}_RPC`, `http://127.0.0.1:${(servers[i]!.address() as AddressInfo).port}`])),
      CHANNEL_ARTIST_HUB_SHANNONS: String(1000 * CKB), CHANNEL_HUB_WORKER_SHANNONS: String(300 * CKB),
    };
    try {
      return await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
        execFile(process.execPath, [script], { env, timeout: 20_000 },
          (e, stdout, stderr) => resolve({ code: e ? (typeof e.code === 'number' ? e.code : -1) : 0, stdout, stderr }));
      });
    } finally {
      await Promise.all(servers.map((x) => new Promise((r) => x.close(r))));
    }
  }

  it.each([
    ['connect_peer', ['artist.connect_peer'], false, /^setup-channels: cannot connect artist -> hub: FnnRpcError -32000: .*<masked>.*\n$/],
    ['open_channel', ['artist.open_channel'], true, /^setup-channels: cannot open artist -> hub: FnnRpcError -32000: .*<masked>.*\n$/],
    ['node_info', ['hub.node_info'], false, /^setup-channels: FnnRpcError -32000: .*<masked>.*\n$/],
  ])('%s fails: exit 1, one masked line with pair, class and code', async (_m, failing, preconnect, shape) => {
    const r = await run(failing, preconnect);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(shape);
    expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
    expect(r.stderr + r.stdout).not.toMatch(MASKED_SHAPES);
  });

  it('our own message that names a channel by its id is masked too', async () => {
    // A ready Hub channel with the fake's fee (1000) where the script expects 50000: the error names the channel.
    const r = await run([], true, (fake) => { fake.addChannel('hub', 'w1', { a: 200 * CKB, b: 0 }); });
    expect([r.code, r.stderr]).toEqual([1, 'setup-channels: ready channel <masked> (hub -> w1) has forwarding fee 1000, configured 50000: fix it by hand (update_channel) or set HUB_FEE_PPM\n']);
  });
});
