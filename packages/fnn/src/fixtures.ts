import { readFileSync } from 'node:fs';
// Test-only entry `@framemesh/fnn/fixtures` (same name as in protocol): FakeFnn + fixture checks + node:fs loader.
// Server code imports the client from the package root and never this.
export { FakeFnn } from './fake.ts';
export type { FakeOptions } from './fake.ts';
import { RESPONSE_DECODERS, type Decoder } from './codec.ts';
import type { FnnMethod } from './types.ts';

// AC-0.2 helper. A fixture is a file `fixtures/<source>/<method>.json` = `{ "request": <params>, "response": <result> }`.
// `source` is `reference` (copied from the v0.10.1 RPC reference text, NOT from a node) or `live` (a recorded
// real answer, recorded by scripts/record-live.ts). The test of each directory runs every file through `checkFixture`.

/** A recorded call that failed has `error` (JSON-RPC error object) instead of `response`. */
export interface Fixture { request: unknown; response?: unknown; error?: unknown }

export function loadFixture(path: string): Fixture {
  const f = JSON.parse(readFileSync(path, 'utf8')) as Fixture;
  if (typeof f !== 'object' || f === null || !('request' in f) || !('response' in f || 'error' in f)) {
    throw new Error(`${path}: fixture needs "request" and "response" or "error"`);
  }
  return f;
}

/** Parses the fixture's response with the method's decoder; throws FnnShapeError / FnnRangeError when it does not fit. An error-only fixture has nothing to parse (undefined). */
export function checkFixture(method: FnnMethod, fixture: Fixture) {
  if (!('response' in fixture)) return undefined;
  const input = method === 'parse_invoice' ? (fixture.request as { invoice: string }).invoice : undefined;
  return (RESPONSE_DECODERS[method] as Decoder)(fixture.response, input);
}
export { serveFnn, callFnn } from './fake-rpc.ts';
