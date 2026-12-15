import { describe, expect, it } from 'vitest';
import { FnnHttpError, FnnRpcError, maskNodeText, safeNodeText } from './index.ts';

// Made-up values only.
const HASH = `Hash256(0x${'1234abcd'.repeat(8)})`;
const PEER = `Qm${'Zx'.repeat(22)}`; // a base58 peer id may hold no digit
const ADDR = `/ip4/192.0.2.7/tcp/8228/p2p/${PEER}`;

describe('safeNodeText', () => {
  it('keeps class name and code, masks 0x hex, bare hex, multiaddresses and peer ids', () => {
    expect(safeNodeText(new FnnRpcError(-32000, `Payment session already exists: ${HASH}`))).toBe('FnnRpcError -32000: Payment session already exists: Hash256(<masked>)');
    expect(safeNodeText(new FnnRpcError(-32602, `bare ${'ab12'.repeat(10)} end`))).toBe('FnnRpcError -32602: bare <masked> end');
    expect(safeNodeText(new FnnRpcError(1, `dial ${ADDR} failed`))).toBe('FnnRpcError 1: dial <masked> failed');
    expect(safeNodeText(new FnnRpcError(1, `/dns4/node.invalid/tcp/1 and peer ${PEER}`))).toBe('FnnRpcError 1: <masked> and peer <masked>');
    expect(safeNodeText(new FnnRpcError(1, `a\n${HASH}\nb`))).not.toMatch(/\n|1234abcd/);
  });
  it('leaves a text with nothing to mask, and short hex, as it is', () => {
    expect(safeNodeText(new FnnRpcError(-32000, 'PathFind error: no path found (0x2a)'))).toBe('FnnRpcError -32000: PathFind error: no path found (0x2a)');
    expect(safeNodeText(new FnnHttpError(502))).toBe('FnnHttpError: fnn http status 502');
  });
  it('a value that is not an Error is printed as a bare word', () => {
    expect(safeNodeText(HASH)).toBe('error');
    expect(safeNodeText(undefined)).toBe('error');
  });
});

describe('maskNodeText', () => {
  it.each([
    ['0X and upper-case hex', `0X${'AB12'.repeat(16)}`],
    ['0x and 15 hex digits', `0x${'a1b2c'.repeat(3)}`],
    ['bare hex of 16 and of 39', `${'ab12'.repeat(4)} ${'ab12'.repeat(9)}abc`],
    ['a public key without 0x', `Pubkey(02${'cd34'.repeat(16)})`],
    ['an outpoint with its index', `OutPoint(0x${'1234abcd'.repeat(9)}:1)`],
    ['a CKB address', `ckt1qz${'q9x8'.repeat(22)}`],
    ['a Fiber invoice', `fibt1000000001p${'q9x8'.repeat(22)}`],
    ['an ed25519 peer id', `12D3KooW${'Zx'.repeat(22)}`],
    ['a bare ip:port', '192.0.2.7:8228'],
    ['an IPv6 address', '2001:db8::7 and [2001:db8::7]:8228 and 2001:db8:1:2:3:4:5:6'],
    ['an id under an underscore', `channel_0x${'ab12'.repeat(8)}`],
    ['JSON with nested ids', JSON.stringify({ a: { peer_id: PEER, ch: `0x${'ab12'.repeat(16)}` } })],
  ])('%s is masked', (_name, text) => {
    expect(maskNodeText(`x ${text} y`)).not.toMatch(/ab12|AB12|a1b2|cd34|1234abcd|q9x8|ZxZx|192\.0|2001|db8/);
  });
  it('keeps role and pair names, decimal amounts, timeouts, times, short hex and Rust paths', () => {
    const t = 'hub -> w1 amount 123456789012345678 timed out after 60000 ms (0x2a) at 10:42:00 in fiber::rpc::error v0.10.1';
    expect(maskNodeText(t)).toBe(t);
  });
  it('is one bounded line however long the node text is', () => {
    const out = maskNodeText(`${'word\n'.repeat(100_000)}${HASH}`);
    expect(out).toMatch(/^(word ?)+\.\.\.$/);
    expect(out.length).toBeLessThanOrEqual(303);
  });
});
