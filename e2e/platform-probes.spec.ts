// Browser platform probes (ADR-0005): what protocol and AC-25 rely on behaves the same in Node 22 and Chromium.
import { deflateSync } from 'node:zlib';
import { test, expect } from '@playwright/test';

const hex = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString('hex');
const bytes = (n: number, f: (i: number) => number) => Uint8Array.from({ length: n }, (_, i) => f(i) & 255);

const key = bytes(32, (i) => i);
const nonce = bytes(12, (i) => 200 + i);
const aad = 'job-1:0:0xabc';
const data = bytes(1000, (i) => i * 7);

test.beforeEach(async ({ page }) => {
  // https origin without network: WebCrypto requires a secure context
  await page.route('https://probe.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>probe</title>' }));
  await page.goto('https://probe.test/');
});

test('AES-256-GCM and SHA-256 match byte for byte in Node and Chromium', async ({ page }) => {
  const ck = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(aad) }, ck, data);
  const node = { ct: hex(ct), sha: hex(await crypto.subtle.digest('SHA-256', key)) };
  expect(node.ct.length / 2).toBe(data.length + 16);

  const browser = await page.evaluate(async ([key, nonce, aad, data, ctHex]) => {
    const h = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
    const u = (a: readonly number[]) => new Uint8Array(a);
    const iv = u(nonce), ad = new TextEncoder().encode(aad);
    const ck = await crypto.subtle.importKey('raw', u(key), 'AES-GCM', false, ['encrypt', 'decrypt']);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ad }, ck, u(data));
    const back = u(ctHex.match(/../g)!.map((x) => parseInt(x, 16)));
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: ad }, ck, back);
    return { ct: h(ct), sha: h(await crypto.subtle.digest('SHA-256', u(key))), roundtrip: h(pt) };
  }, [[...key], [...nonce], aad, [...data], node.ct] as const);

  expect(browser).toEqual({ ...node, roundtrip: hex(data) });
});

test("DecompressionStream('deflate') inflates a zlib stream (PNG IDAT) in Node and Chromium", async ({ page }) => {
  const z = deflateSync(data);
  const inflate = async (b: Uint8Array) =>
    new Uint8Array(await new Response(new Blob([new Uint8Array(b)]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  expect(hex(await inflate(z))).toBe(hex(data));
  const browser = await page.evaluate(async (z) => {
    const s = new Blob([new Uint8Array(z)]).stream().pipeThrough(new DecompressionStream('deflate'));
    return [...new Uint8Array(await new Response(s).arrayBuffer())];
  }, [...z]);
  expect(browser).toEqual([...data]);
});

test('routeWebSocket stubs the server WS (for AC-25)', async ({ page }) => {
  await page.routeWebSocket('wss://probe.test/ws/jobs/x', (ws) => {
    ws.onMessage((m) => ws.send(JSON.stringify({ type: 'job_state', status: 'running', echo: m, ts: 0 })));
  });
  const got = await page.evaluate(
    () =>
      new Promise<string>((ok) => {
        const ws = new WebSocket('wss://probe.test/ws/jobs/x');
        ws.onopen = () => ws.send('hi');
        ws.onmessage = (e) => ok(String(e.data));
      }),
  );
  expect(JSON.parse(got)).toMatchObject({ type: 'job_state', echo: 'hi' });
});
