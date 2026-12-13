// Крипта и форматы protocol v0 (ADR-0005). Только WebCrypto: один код в Node и браузере.
import { DEFAULT_THRESHOLDS } from "./constants.ts";
import type { Hex, VerifyInput, VerifyResult } from "./types.ts";

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

export const encodeAad = (job_id: string, k: number, node_id: string): string =>
  `${job_id}:${k}:${node_id}`;
export const invoiceDescription = (job_id: string, k: number): string =>
  `${job_id}:${k}`;

export function bytesToHex(b: Uint8Array): Hex {
  let s = "0x";
  for (const v of b) s += v.toString(16).padStart(2, "0");
  return s as Hex;
}

export function hexToBytes(h: string): Uint8Array<ArrayBuffer> {
  if (!/^0x(?:[0-9a-f]{2})*$/i.test(h))
    throw new Error(`invalid hex: ${h.slice(0, 20)}`);
  const out = new Uint8Array((h.length - 2) / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(h.slice(2 + 2 * i, 4 + 2 * i), 16);
  return out;
}

export function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000)
    s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

export async function sha256(b: Uint8Array): Promise<Hex> {
  return bytesToHex(
    new Uint8Array(await subtle.digest("SHA-256", new Uint8Array(b))),
  );
}

const aesKey = (key: Hex) =>
  subtle.importKey("raw", new Uint8Array(hexToBytes(key)), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);

export async function encryptFrame(
  png: Uint8Array,
  aad: string,
  opts: { key?: Hex; nonce?: Hex } = {},
): Promise<{ key: Hex; nonce: Hex; ct: Uint8Array }> {
  const key =
    opts.key ?? bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  const nonce =
    opts.nonce ?? bytesToHex(crypto.getRandomValues(new Uint8Array(12)));
  const ct = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(hexToBytes(nonce)),
      additionalData: enc.encode(aad),
    },
    await aesKey(key),
    new Uint8Array(png),
  );
  return { key, nonce, ct: new Uint8Array(ct) };
}

export async function decryptFrame(
  ct: Uint8Array,
  key: Hex,
  nonce: Hex,
  aad: string,
): Promise<Uint8Array | null> {
  try {
    const pt = await subtle.decrypt(
      {
        name: "AES-GCM",
        iv: new Uint8Array(hexToBytes(nonce)),
        additionalData: enc.encode(aad),
      },
      await aesKey(key),
      new Uint8Array(ct),
    );
    return new Uint8Array(pt);
  } catch {
    // ожидаемый провал: тег не сошёлся (ADR-0005). Битый hex/длина ключа бросают выше, в hexToBytes.
    return null;
  }
}

export async function merkleRoot(payment_hashes: Hex[]): Promise<Hex> {
  if (payment_hashes.length === 0) return `0x${"00".repeat(32)}`;
  let level = payment_hashes.map(hexToBytes);
  while (level.length > 1) {
    const next: Uint8Array<ArrayBuffer>[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const l = level[i]!;
      const r = level[i + 1] ?? l;
      const buf = new Uint8Array(64);
      buf.set(l);
      buf.set(r, 32);
      next.push(hexToBytes(await sha256(buf)));
    }
    level = next;
  }
  return bytesToHex(level[0]!);
}

export async function verifyFrame(input: VerifyInput): Promise<VerifyResult> {
  const t0 = performance.now();
  const done = (r: Omit<VerifyResult, "verify_ms">): VerifyResult => ({
    ...r,
    verify_ms: performance.now() - t0,
  });
  const none = { ssim: null, tile_score: null, laplace_ratio: null };
  if (
    (await sha256(hexToBytes(input.preimage))) !==
    input.payment_hash.toLowerCase()
  ) {
    return done({ verdict: "HASH_MISMATCH", ...none });
  }
  const png = await decryptFrame(
    input.ct,
    input.preimage,
    input.nonce,
    input.aad,
  );
  if (!png) return done({ verdict: "GCM_AUTH_FAIL", ...none });
  // v0 (M0): шаги 3–4 (SSIM, tile-check) — заглушка PASS; настоящие — N3 (M1).
  void (input.thresholds ?? DEFAULT_THRESHOLDS);
  return done({
    verdict: "PASS",
    ssim: 1,
    tile_score: 1,
    laplace_ratio: 1,
    png,
  });
}
