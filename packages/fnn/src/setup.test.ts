import type { NetworkInfo, NodeRole } from '@framemesh/protocol';
import { fixtures } from '@framemesh/protocol/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FnnRpcError, SetupError, assertNetworkInfo, parseSetupEnv, setupChannels } from './index.ts';
import type { Fnn, SetupConfig } from './index.ts';
import { FakeFnn } from './fixtures.ts';
import { maskNodeText } from './errors.ts';
import { peerIdOf } from './peerid.ts';

const CKB = 100_000_000;
const ROLES: NodeRole[] = ['artist', 'hub', 'w1', 'w2', 'w3'];
const DIAL = { hub: '10.77.10.3:8228', w1: '10.77.11.3:8228', w2: '10.77.12.3:8228', w3: '10.77.13.3:8228' };

function stand(opts = {}, unreachable?: NodeRole) {
  const fake = new FakeFnn(opts);
  const nodes = Object.fromEntries(ROLES.map((r) => [r, fake.addNode(r, { unreachable: r === unreachable })])) as Record<NodeRole, Fnn>;
  const cfg: SetupConfig = {
    nodes, dial: DIAL, funding: { artist_hub: 1000 * CKB, hub_worker: 300 * CKB }, hub_fee_ppm: 50_000,
    timeout_ms: 60_000, peer_timeout_ms: 10_000, poll_ms: 1000,
  };
  const opens = vi.spyOn(nodes.artist, 'open_channel');
  const hubOpens = vi.spyOn(nodes.hub, 'open_channel');
  return { fake, nodes, cfg, opens, hubOpens, openCount: () => opens.mock.calls.length + hubOpens.mock.calls.length };
}
/** What the chain does: every negotiating channel gets funded. */
const confirm = (fake: FakeFnn) => {
  for (const c of fake.channels) if (c.state === 'NegotiatingFunding') fake.markReady(c.id);
};
/** Runs the setup while "the chain" confirms every negotiating channel one poll after it appears (a few seconds in all). */
async function run(fake: FakeFnn, cfg: SetupConfig, confirmAfterMs = 3000) {
  const p = setupChannels(cfg);
  p.catch(() => {}); // asserted below; no unhandled rejection while the clock moves
  await vi.advanceTimersByTimeAsync(confirmAfterMs);
  for (let i = 0; i < 120; i++) {
    confirm(fake);
    await vi.advanceTimersByTimeAsync(1000);
  }
  return p;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('setupChannels', () => {
  it('first run opens exactly four channels with the right amounts and fees and returns a valid description', async () => {
    const { fake, cfg, opens, hubOpens } = stand();
    const net = await run(fake, cfg);
    const idOf = (r: NodeRole) => fake.nodeId(r);
    expect(opens.mock.calls.map((c) => c[0])).toEqual([{ node_id: idOf('hub'), funding_amount: 1000 * CKB }]);
    expect(hubOpens.mock.calls.map((c) => c[0])).toEqual(
      (['w1', 'w2', 'w3'] as const).map((w) => ({ node_id: idOf(w), funding_amount: 300 * CKB, tlc_fee_proportional_millionths: 50_000 })),
    );
    expect(net.nodes).toEqual(ROLES.map((role) => ({ role, node_id: idOf(role) })));
    expect(net.channels.map((c) => [c.from, c.to, c.fee_ppm, c.capacity, c.local_balance, c.ready])).toEqual([
      ['artist', 'hub', 1000, 900 * CKB, 900 * CKB, true],
      ['hub', 'w1', 50_000, 200 * CKB, 200 * CKB, true],
      ['hub', 'w2', 50_000, 200 * CKB, 200 * CKB, true],
      ['hub', 'w3', 50_000, 200 * CKB, 200 * CKB, true],
    ]);
    for (const c of net.channels) expect(c.funding_tx).toMatch(/^0x[0-9a-f]{64}$/);
    expect(net.hub_peers.sort()).toEqual((['artist', 'w1', 'w2', 'w3'] as const).map(idOf).sort());
    expect(() => assertNetworkInfo(net)).not.toThrow();
  });

  it('a second run opens nothing and describes the same network', async () => {
    const { fake, cfg, openCount } = stand();
    const first = await run(fake, cfg);
    expect(openCount()).toBe(4);
    const second = await setupChannels(cfg);
    expect(openCount()).toBe(4);
    expect(second).toEqual(first);
  });

  it('a channel that never becomes ready times out with a clear error', async () => {
    const { fake, cfg } = stand();
    const p = expect(setupChannels(cfg)).rejects.toThrow(/timeout after 60000 ms: channel artist -> hub not ready on both sides.*abandon_channel.*run again/);
    await vi.advanceTimersByTimeAsync(65_000);
    await p;
    expect(fake.channels.every((c) => c.state === 'NegotiatingFunding')).toBe(true);
  });

  it('a channel still negotiating from an earlier run is waited for, not duplicated', async () => {
    const { fake, cfg, openCount } = stand();
    const early = expect(setupChannels({ ...cfg, timeout_ms: 5000 })).rejects.toThrow(SetupError);
    await vi.advanceTimersByTimeAsync(6000);
    await early;
    expect(openCount()).toBe(1); // strictly one at a time: the first never got ready, nothing else was opened
    const net = await run(fake, cfg);
    expect(openCount()).toBe(4); // the negotiating one was waited for, not opened again
    expect(net.channels).toHaveLength(4);
    expect(fake.channels).toHaveLength(4);
  });

  it('only the missing channel is opened when the others are ready', async () => {
    const { fake, cfg, hubOpens, opens } = stand();
    await run(fake, cfg);
    fake.channels.splice(fake.channels.findIndex((c) => c.b.node === 'w2'), 1);
    const net = await run(fake, cfg);
    expect(opens).toHaveBeenCalledTimes(1);
    expect(hubOpens).toHaveBeenCalledTimes(4);
    expect(net.channels.map((c) => c.to)).toEqual(['hub', 'w1', 'w2', 'w3']);
  });

  it('a failed open record (funding aborted) is ignored: the channel is opened again', async () => {
    const { fake, cfg, nodes } = stand();
    // an earlier run left an aborted record on the Artist (live/list_channels.json: Closed, FUNDING_ABORTED)
    fake.opts.failOpens = true;
    await nodes.artist.connect_peer({ address: `/ip4/10.77.10.3/tcp/8228/p2p/${peerIdOf(fake.nodeId('hub'))}` });
    await nodes.artist.open_channel({ node_id: fake.nodeId('hub'), funding_amount: 1000 * CKB });
    fake.opts.failOpens = false;
    expect(await nodes.artist.list_channels({ only_pending: true })).toMatchObject([{ state: 'Closed' }]);
    const net = await run(fake, cfg);
    expect(net.channels).toHaveLength(4);
    expect(fake.channels.filter((c) => c.state === 'Closed')).toHaveLength(1);
    expect(fake.channels.filter((c) => c.state === 'ChannelReady')).toHaveLength(4);
  });

  it('an open that the node aborts while waiting is an error, not a hang', async () => {
    const { fake, cfg } = stand({ failOpens: true });
    const p = expect(setupChannels(cfg)).rejects.toThrow(/artist -> hub is gone before it was ready/);
    await vi.advanceTimersByTimeAsync(2000);
    await p;
    expect(fake.channels.length).toBeGreaterThan(0);
  });

  it('a peer that cannot be connected fails before any channel is opened', async () => {
    const { cfg, nodes, openCount } = stand();
    vi.spyOn(nodes.hub, 'connect_peer').mockRejectedValue(new FnnRpcError(-32000, 'unreachable'));
    await expect(setupChannels(cfg)).rejects.toThrow(/cannot connect hub -> w1/);
    expect(openCount()).toBe(0);
  });

  it('funding below the node minimum fails before anything is opened or dialled', async () => {
    const { cfg, nodes, openCount } = stand();
    const connect = vi.spyOn(nodes.artist, 'connect_peer');
    await expect(setupChannels({ ...cfg, funding: { artist_hub: 1000 * CKB, hub_worker: 99 * CKB } })).rejects.toThrow(/hub_worker is 9900000000/);
    expect(openCount()).toBe(0);
    expect(connect).not.toHaveBeenCalled();
  });

  it('funding of exactly the minimum is refused too: nothing would be spendable', async () => {
    const { cfg, openCount } = stand();
    await expect(setupChannels({ ...cfg, funding: { artist_hub: 100 * CKB, hub_worker: 300 * CKB } })).rejects.toThrow(/artist_hub is 10000000000 shannons; it must exceed.*funding minus 10000000000/);
    expect(openCount()).toBe(0);
  });

  it('a bad dial address is a configuration error before anything is opened', async () => {
    const { cfg, openCount } = stand();
    await expect(setupChannels({ ...cfg, dial: { ...DIAL, w2: 'hub-w2:8228' } })).rejects.toThrow(/^p2p address of w2 must be <ipv4>:<port>$/); // the value is not echoed
    expect(openCount()).toBe(0);
  });

  it('the Hub fee is on the Hub side of Hub -> Wi: a payment through the Hub costs 5%', async () => {
    const { fake, cfg, nodes } = stand();
    await run(fake, cfg);
    const inv = await nodes.w1.new_invoice({ amount: 1_000_000, currency: 'Fibt', hash_algorithm: 'sha256' });
    const sent = await nodes.artist.send_payment({ invoice: inv.invoice_address, max_fee_amount: 100_000, max_fee_rate: 50 });
    expect(sent.fee).toBe(50_000);
  });
});

describe('setupChannels waits for the peers', () => {
  it('opens nothing until every dialled peer is listed (connect_peer only queues the dial)', async () => {
    const { fake, cfg, openCount } = stand({ deferConnections: true });
    const p = setupChannels(cfg);
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(openCount()).toBe(0);
    fake.connectPending();
    await vi.advanceTimersByTimeAsync(1000);
    expect(openCount()).toBe(1);
    for (let i = 0; i < 60; i++) { confirm(fake); await vi.advanceTimersByTimeAsync(1000); }
    expect((await p).channels).toHaveLength(4);
    expect(openCount()).toBe(4);
  });

  it('a peer that never appears (unreachable address) fails after the peer timeout with nothing opened', async () => {
    const { fake, cfg, openCount } = stand({}, 'w3');
    const p = expect(setupChannels(cfg)).rejects.toThrow(/timeout after 10000 ms: peers not connected \(nothing was opened\): hub -> w3/);
    await vi.advanceTimersByTimeAsync(12_000);
    await p;
    expect(openCount()).toBe(0);
    expect(fake.channels).toHaveLength(0);
  });
});

describe('setupChannels opens', () => {
  it('a peer listed before its Init: "feature not found" once, then one more try opens every channel', async () => {
    const { fake, cfg, openCount } = stand({ initLag: true });
    const net = await run(fake, cfg, 8000);
    expect(net.channels).toHaveLength(4);
    expect(openCount()).toBe(8); // four failed first tries and four that worked
  });

  it('an open error names the pair, like a connect error', async () => {
    const { fake, cfg, nodes, openCount } = stand();
    vi.spyOn(nodes.hub, 'open_channel').mockRejectedValue(new FnnRpcError(-32000, 'no money'));
    const p = expect(setupChannels(cfg)).rejects.toThrow(/cannot open hub -> w1: .*no money/);
    for (let i = 0; i < 10; i++) { confirm(fake); await vi.advanceTimersByTimeAsync(1000); }
    await p;
    expect(openCount()).toBe(2); // artist -> hub and the failed hub -> w1
  });

  it('a "feature not found" that stays after the second try is an error naming the pair', async () => {
    const { cfg, nodes } = stand();
    vi.spyOn(nodes.artist, 'open_channel').mockRejectedValue(new FnnRpcError(-32000, 'feature not found'));
    const p = expect(setupChannels(cfg)).rejects.toThrow(/cannot open artist -> hub: .*feature not found/);
    await vi.advanceTimersByTimeAsync(2000);
    await p;
  });

  it('a channel that is still negotiating with another fee is waited for and written as it is', async () => {
    const { fake, cfg } = stand();
    const first = setupChannels(cfg);
    first.catch(() => {});
    for (let i = 0; i < 60; i++) {
      for (const c of fake.channels) if (c.b.node === 'w1') c.a.fee_ppm = 777; // the opener's side fee differs from the config
      confirm(fake);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect((await first).channels.find((c) => c.to === 'w1')?.fee_ppm).toBe(777);
  });
});

describe('setupChannels: one open at a time (the node funds from one cell)', () => {
  /** every open call sees how many channels are still unfunded in the fake network at that moment */
  const unfundedAtOpen = (fake: FakeFnn, nodes: Record<NodeRole, Fnn>) => {
    const seen: number[] = [];
    for (const r of ['artist', 'hub'] as const) {
      const real = nodes[r].open_channel.bind(nodes[r]);
      nodes[r].open_channel = async (req) => { seen.push(fake.channels.filter((c) => c.state === 'NegotiatingFunding').length); return real(req); };
    }
    return seen;
  };

  it('never has two unready opens: every open finds no channel still negotiating, on any node', async () => {
    const { fake, nodes, cfg } = stand({ singleCell: true });
    const seen = unfundedAtOpen(fake, nodes);
    const net = await run(fake, cfg);
    expect(net.channels).toHaveLength(4);
    expect(seen).toEqual([0, 0, 0, 0]);
  });

  const oldWay = async (fake: FakeFnn, nodes: Record<NodeRole, Fnn>) => {
    for (const w of ['w1', 'w2', 'w3'] as const) await nodes.hub.connect_peer({ address: `/ip4/10.0.0.1/tcp/1/p2p/${peerIdOf(fake.nodeId(w))}` });
    for (const w of ['w1', 'w2', 'w3'] as const) await nodes.hub.open_channel({ node_id: fake.nodeId(w), funding_amount: 300 * CKB });
  };

  it('the busy cell reproduces the live failure of the old way (three Hub opens at once): the later ones are lost', async () => {
    const { fake, nodes } = stand({ singleCell: true });
    await oldWay(fake, nodes);
    expect(fake.channels.map((c) => c.state)).toEqual(['NegotiatingFunding', 'Closed', 'Closed']);
  });

  it('a rerun after the server-install failure finishes the work: the negotiating channel is waited for (not opened twice), the lost ones (Closed records) are opened again', async () => {
    const { fake, nodes, cfg, openCount } = stand({ singleCell: true });
    await oldWay(fake, nodes); // Hub -> w1 negotiating, Hub -> w2 and w3 aborted, no Artist -> Hub
    const before = openCount();
    const net = await run(fake, cfg);
    expect(net.channels.map((c) => `${c.from}>${c.to}`)).toEqual(['artist>hub', 'hub>w1', 'hub>w2', 'hub>w3']);
    expect(fake.channels.filter((c) => c.state === 'ChannelReady')).toHaveLength(4);
    // w1 was not opened again (it was negotiating): 3 opens, not 4; the two Closed records stay as they are
    expect(openCount() - before).toBe(3);
    expect(fake.channels.filter((c) => c.b.node === 'w1')).toHaveLength(1);
  });

  it('a rerun after a timeout with one channel ready and the next negotiating opens only what is missing', async () => {
    const { fake, nodes, cfg, openCount } = stand({ singleCell: true });
    const early = expect(setupChannels({ ...cfg, timeout_ms: 5000 })).rejects.toThrow(/timeout/);
    await vi.advanceTimersByTimeAsync(1000);
    confirm(fake); // Artist -> Hub is ready, Hub -> w1 opens and stays unconfirmed
    await vi.advanceTimersByTimeAsync(10_000);
    await early;
    expect(openCount()).toBe(2);
    const seen = unfundedAtOpen(fake, nodes);
    const net = await run(fake, cfg);
    expect(net.channels).toHaveLength(4);
    expect(openCount()).toBe(4); // 2 more: w2 and w3; nothing twice
    expect(seen).toEqual([0, 0]);
  });
});

describe('setupChannels: busy check and readiness (review 920.52 S6, S8, S9, S15)', () => {
  const FAKE_ID = `0x${'ab12'.repeat(16)}` as const;
  /** a channel that `holder` opened to `to` and that nobody confirms: the holder's cell is busy */
  const hold = async (fake: FakeFnn, nodes: Record<NodeRole, Fnn>, holder: NodeRole, to: NodeRole) => {
    await nodes[holder].connect_peer({ address: `/ip4/10.0.0.1/tcp/1/p2p/${peerIdOf(fake.nodeId(to))}` });
    await nodes[holder].open_channel({ node_id: fake.nodeId(to), funding_amount: 300 * CKB });
  };

  // artist -> hub is the first pair: the opener is the artist, the acceptor the hub
  it.each([['artist', 'w1', 'opener'], ['hub', 'w1', 'acceptor']] as const)(
    'a %s cell held by its channel to %s (the %s of artist -> hub) blocks the open until the timeout, naming the node and the way out',
    async (...[holder, to]) => {
      const { fake, cfg, nodes, openCount } = stand();
      await hold(fake, nodes, holder, to);
      const before = openCount();
      const p = expect(setupChannels({ ...cfg, timeout_ms: 5000 })).rejects.toThrow(
        new RegExp(`^timeout after 5000 ms: node ${holder} still has channel 0x[0-9a-f]{6}…[0-9a-f]{4} \\(NegotiatingFunding\\) unfinished, so artist -> hub was not opened.*abandon_channel.*run the setup again`),
      );
      await vi.advanceTimersByTimeAsync(7000);
      await p;
      expect(openCount()).toBe(before); // the open waited for the busy cell, then gave up: nothing was opened
    },
  );

  it('the busy-wait timeout prints the channel id short (first 6 and last 4 digits), never in full', async () => {
    const { fake, cfg, nodes } = stand();
    await hold(fake, nodes, 'artist', 'w1');
    const real = nodes.artist.list_channels.bind(nodes.artist);
    vi.spyOn(nodes.artist, 'list_channels').mockImplementation(async (r) => (await real(r)).map((c) => ({ ...c, channel_id: FAKE_ID })));
    const p = setupChannels({ ...cfg, timeout_ms: 5000 }).then(() => '', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(7000);
    const msg = await p;
    expect(msg).toContain('channel 0xab12ab…ab12 (NegotiatingFunding)');
    expect(msg).not.toContain('ab12ab12');
    expect(maskNodeText(msg)).toBe(msg); // the script's own masking of error text leaves the short form readable
  });

  it('a channel ready on the opener but not on the acceptor is not done: the setup waits and times out', async () => {
    const { fake, cfg, nodes } = stand();
    const real = nodes.hub.list_channels.bind(nodes.hub);
    // the acceptor (hub) still shows the channel as negotiating while the opener's record is ready
    vi.spyOn(nodes.hub, 'list_channels').mockImplementation(async (r) => (await real(r)).map((c) => ({ ...c, state: 'AwaitingChannelReady' })));
    const p = expect(setupChannels({ ...cfg, timeout_ms: 5000 })).rejects.toThrow(/timeout after 5000 ms: channel artist -> hub not ready on both sides/);
    for (let i = 0; i < 4; i++) { confirm(fake); await vi.advanceTimersByTimeAsync(2000); }
    await p;
    expect(fake.channels.find((c) => c.b.node === 'hub')?.state).toBe('ChannelReady'); // the opener's side was ready all along
  });
});

describe('setupChannels refuses a wrong setup before any dial', () => {
  it('a node of another chain than Pudge: nothing is dialled or opened', async () => {
    const { cfg, nodes, openCount } = stand();
    const connect = vi.spyOn(nodes.artist, 'connect_peer');
    const hubConnect = vi.spyOn(nodes.hub, 'connect_peer');
    for (const role of ROLES) {
      const real = nodes[role];
      const other: Fnn = { ...real, node_info: async () => ({ ...(await real.node_info()), chain_hash: `0x${'77'.repeat(32)}` }) };
      await expect(setupChannels({ ...cfg, nodes: { ...nodes, [role]: other } })).rejects.toThrow(new RegExp(`node ${role} is not on the CKB test network`));
    }
    expect(connect).not.toHaveBeenCalled();
    expect(hubConnect).not.toHaveBeenCalled();
    expect(openCount()).toBe(0);
  });

  it('two roles that answer with the same node id', async () => {
    const { cfg, nodes, openCount } = stand();
    const connect = vi.spyOn(nodes.artist, 'connect_peer');
    await expect(setupChannels({ ...cfg, nodes: { ...nodes, w2: nodes.w1 } })).rejects.toThrow(/w1 and w2 are the same node/);
    expect(connect).not.toHaveBeenCalled();
    expect(openCount()).toBe(0);
  });

  it('a ready Hub channel with another forwarding fee is an error naming the channel and both values', async () => {
    const { fake, cfg, openCount } = stand();
    await run(fake, cfg);
    await expect(setupChannels({ ...cfg, hub_fee_ppm: 1000 })).rejects.toThrow(new RegExp(`${fake.channels.find((c) => c.b.node === 'w1')!.id}.*hub -> w1.*50000.*1000`));
    expect(openCount()).toBe(4);
  });

  it('the run fails (so no file is written) when the description does not validate', async () => {
    const { fake, cfg, nodes } = stand();
    await run(fake, cfg);
    const list = nodes.artist.list_channels.bind(nodes.artist);
    vi.spyOn(nodes.artist, 'list_channels').mockImplementation(async (r) => (await list(r)).map((c) => ({ ...c, funding_tx: '0x12' as const })));
    await expect(setupChannels(cfg)).rejects.toThrow(/network.json: channel artist -> hub/);
  });
});

describe('assertNetworkInfo', () => {
  const good = (): NetworkInfo => structuredClone(fixtures.networkInfo);
  const bad = (mutate: (n: NetworkInfo) => void, re: RegExp) => {
    const n = good();
    mutate(n);
    expect(() => assertNetworkInfo(n)).toThrow(re);
  };
  it('accepts the contract fixture', () => expect(() => assertNetworkInfo(good())).not.toThrow());
  it('rejects wrong roles, bad or repeated node ids', () => {
    bad((n) => { n.nodes.pop(); }, /nodes must be/);
    bad((n) => { n.nodes[2]!.node_id = '0x12'; }, /node_id of w1/);
    bad((n) => { n.nodes[4]!.node_id = n.nodes[3]!.node_id; }, /node_id repeated/);
  });
  it('rejects the wrong channel set, bad or repeated ids, numbers and ready', () => {
    bad((n) => { n.channels.pop(); }, /four channels/);
    bad((n) => { [n.channels[1], n.channels[2]] = [n.channels[2]!, n.channels[1]!]; }, /channel 1 must be hub -> w1/);
    bad((n) => { n.channels[0]!.funding_tx = '0x12'; }, /ids must be 32-byte hex/);
    bad((n) => { n.channels[0]!.channel_id = '0x12'; }, /ids must be 32-byte hex/);
    bad((n) => { n.channels[2]!.channel_id = n.channels[1]!.channel_id; }, /channel_id repeated/);
    bad((n) => { n.channels[0]!.capacity = -1; }, /numbers or ready/);
    bad((n) => { n.channels[0]!.fee_ppm = 1.5; }, /numbers or ready/);
    bad((n) => { n.channels[0]!.ready = false; }, /numbers or ready/);
  });
  it('rejects bad hub peers and an explorer URL without {tx}', () => {
    bad((n) => { n.hub_peers.push('02ab' as never); }, /hub_peers/);
    bad((n) => { n.explorer_tx_url = 'https://example.org/'; }, /explorer_tx_url/);
  });
});

describe('parseSetupEnv', () => {
  const full = {
    FNN_ARTIST_RPC: 'http://10.77.1.2:8227', FNN_HUB_RPC: 'http://10.77.2.2:8227', FNN_W1_RPC: 'http://10.77.3.2:8227',
    FNN_W2_RPC: 'http://10.77.4.2:8227', FNN_W3_RPC: 'http://10.77.5.2:8227',
    CHANNEL_ARTIST_HUB_SHANNONS: '100000000000', CHANNEL_HUB_WORKER_SHANNONS: '30000000000',
  };
  it('reads the amounts, defaults the p2p addresses to the compose table, the fee to 5% and the timeout', () => {
    const { urls, config } = parseSetupEnv(full);
    expect(urls.hub).toBe('http://10.77.2.2:8227');
    expect(config).toEqual({
      dial: DIAL, funding: { artist_hub: 100_000_000_000, hub_worker: 30_000_000_000 }, hub_fee_ppm: 50_000, timeout_ms: 900_000, peer_timeout_ms: 60_000,
    });
  });
  it('lets the environment override the addresses (laptop)', () => {
    expect(parseSetupEnv({ ...full, FNN_HUB_P2P: '127.0.0.1:18328', HUB_FEE_PPM: '1000' }).config).toMatchObject({
      dial: { ...DIAL, hub: '127.0.0.1:18328' }, hub_fee_ppm: 1000,
    });
  });
  it('takes amounts and timeouts as decimal integers only', () => {
    expect(() => parseSetupEnv({ ...full, CHANNEL_ARTIST_HUB_SHANNONS: '0x2540be400' })).toThrow(/CHANNEL_ARTIST_HUB_SHANNONS must be a decimal integer/);
    expect(() => parseSetupEnv({ ...full, CHANNEL_HUB_WORKER_SHANNONS: '1e10' })).toThrow(/CHANNEL_HUB_WORKER_SHANNONS must be a decimal integer/);
    expect(() => parseSetupEnv({ ...full, PEER_READY_TIMEOUT_MS: '-5' })).toThrow(/PEER_READY_TIMEOUT_MS/);
  });
  it('names every missing or bad variable at once', () => {
    const { FNN_W2_RPC, CHANNEL_HUB_WORKER_SHANNONS, ...rest } = full;
    void FNN_W2_RPC; void CHANNEL_HUB_WORKER_SHANNONS;
    expect(() => parseSetupEnv({ ...rest, CHANNEL_ARTIST_HUB_SHANNONS: 'lots' })).toThrow(
      /FNN_W2_RPC is missing.*CHANNEL_ARTIST_HUB_SHANNONS must be a decimal integer.*CHANNEL_HUB_WORKER_SHANNONS is missing/,
    );
  });
});
