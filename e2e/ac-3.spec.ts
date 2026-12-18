// AC-3: the browser and Node give the same verdict (SPEC §4.5).
// vite builds the @framemesh/protocol bundle in memory and loads it into Chromium (ADR-0007); it does not ship in the product.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { build } from 'vite';
import * as protocol from '@framemesh/protocol';
import type { Hex, Verdict, VerifyResult } from '@framemesh/protocol';

const VECTORS = join(import.meta.dirname, '../packages/protocol/test/vectors');

/** Format of packages/protocol/test/vectors/vectors.json; the files sit next to it. */
interface Vector {
  name: string;
  frame: string;
  ref: string;
  tile: string;
  x: number;
  y: number;
  expect: Verdict;
}

/** verifyFrame input that can be passed into the page: bytes as base64. */
interface WireInput {
  ct: string;
  nonce: Hex;
  aad: string;
  payment_hash: Hex;
  preimage: Hex;
  ref_png: string;
  tile_png: string;
  x: number;
  y: number;
}

type Metrics = Pick<VerifyResult, 'verdict' | 'ssim' | 'tile_score' | 'laplace_ratio'>;

const KEY = `0x${'11'.repeat(32)}` as Hex;
const NONCE = `0x${'22'.repeat(12)}` as Hex;
const AAD = protocol.encodeAad('job-ac3', 0, '0x02ab');

async function wire(frame: Uint8Array, ref: Uint8Array, tile: Uint8Array, x: number, y: number): Promise<WireInput> {
  const { ct } = await protocol.encryptFrame(frame, AAD, { key: KEY, nonce: NONCE });
  return {
    ct: protocol.toBase64(ct),
    nonce: NONCE,
    aad: AAD,
    payment_hash: await protocol.sha256(protocol.hexToBytes(KEY)),
    preimage: KEY,
    ref_png: protocol.toBase64(ref),
    tile_png: protocol.toBase64(tile),
    x,
    y,
  };
}

async function inNode(w: WireInput): Promise<Metrics> {
  const b = protocol.fromBase64;
  const r = await protocol.verifyFrame({ ...w, ct: b(w.ct), ref_png: b(w.ref_png), tile_png: b(w.tile_png) });
  return { verdict: r.verdict, ssim: r.ssim, tile_score: r.tile_score, laplace_ratio: r.laplace_ratio };
}

function inBrowser(page: Page, w: WireInput): Promise<Metrics> {
  return page.evaluate(async (w) => {
    const p = (globalThis as unknown as { protocol: typeof protocol }).protocol;
    const b = p.fromBase64;
    const r = await p.verifyFrame({ ...w, ct: b(w.ct), ref_png: b(w.ref_png), tile_png: b(w.tile_png) });
    return { verdict: r.verdict, ssim: r.ssim, tile_score: r.tile_score, laplace_ratio: r.laplace_ratio };
  }, w);
}

function expectSame(browser: Metrics, node: Metrics) {
  expect(browser.verdict).toBe(node.verdict);
  for (const m of ['ssim', 'tile_score', 'laplace_ratio'] as const) {
    if (node[m] === null) expect(browser[m]).toBeNull();
    else expect(Math.abs((browser[m] ?? NaN) - node[m])).toBeLessThanOrEqual(1e-9);
  }
}

let bundle = '';

test.beforeAll(async () => {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: { entry: join(import.meta.dirname, '../packages/protocol/src/index.ts'), formats: ['iife'], name: 'protocol' },
    },
  });
  const chunk = (Array.isArray(out) ? out[0] : out) as { output: { code?: string }[] };
  bundle = chunk.output[0]?.code ?? '';
  expect(bundle.length).toBeGreaterThan(1000);
});

test.beforeEach(async ({ page }) => {
  // https origin without network: WebCrypto requires a secure context
  await page.route('https://ac3.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>ac-3</title>' }));
  await page.goto('https://ac3.test/');
  await page.addScriptTag({ content: bundle });
});

test('level 0: tampered key, aad and hash give the same result in Node and Chromium', async ({ page }) => {
  const png = Uint8Array.from({ length: 4096 }, (_, i) => (i * 31) & 255);
  const ok = await wire(png, png, png, 0, 0);
  const cases: Record<string, WireInput> = {
    hash: { ...ok, payment_hash: `0x${'00'.repeat(32)}` as Hex },
    aad: { ...ok, aad: protocol.encodeAad('job-ac3', 1, '0x02ab') },
    ct: { ...ok, ct: protocol.toBase64(protocol.fromBase64(ok.ct).map((v, i) => (i === 7 ? v ^ 1 : v))) },
  };
  const want: Record<string, Verdict> = { hash: 'HASH_MISMATCH', aad: 'GCM_AUTH_FAIL', ct: 'GCM_AUTH_FAIL' };
  for (const [name, w] of Object.entries(cases)) {
    const node = await inNode(w);
    expect(node.verdict, name).toBe(want[name]);
    expectSame(await inBrowser(page, w), node);
  }
});

test('AC-2 test vectors: verdict and metrics match to 1e-9', async ({ page }) => {
  test.fixme(!existsSync(join(VECTORS, 'vectors.json')), 'demo scene vectors: task framemesh-920.4');
  const vectors = JSON.parse(readFileSync(join(VECTORS, 'vectors.json'), 'utf8')) as Vector[];
  expect(vectors.length).toBeGreaterThan(0);
  const file = (f: string) => new Uint8Array(readFileSync(join(VECTORS, f)));
  for (const v of vectors) {
    const w = await wire(file(v.frame), file(v.ref), file(v.tile), v.x, v.y);
    const node = await inNode(w);
    expect(node.verdict, v.name).toBe(v.expect);
    expectSame(await inBrowser(page, w), node);
  }
});
