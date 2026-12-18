import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  bytesToHex,
  decryptFrame,
  encodeAad,
  encryptFrame,
  fromBase64,
  hexToBytes,
  invoiceDescription,
  merkleRoot,
  sha256,
  toBase64,
  verifyFrame,
} from "./index.ts";
import type { Hex } from "./index.ts";

const png = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) & 255);
const aad = encodeAad("job_1", 3, "0xabc");
const z = (n: number): Hex => `0x${"00".repeat(n)}`;

describe("formats", () => {
  it("aad and description", () => {
    expect(aad).toBe("job_1:3:0xabc");
    expect(invoiceDescription("job_1", 3)).toBe("job_1:3");
  });
  it("hex", () => {
    expect(bytesToHex(Uint8Array.of(0, 171, 255))).toBe("0x00abff");
    expect(hexToBytes("0x00ABff")).toEqual(Uint8Array.of(0, 171, 255));
    expect(hexToBytes("0x")).toEqual(new Uint8Array());
    for (const bad of ["0xabc", "0xzz", "00ab", "ab"])
      expect(() => hexToBytes(bad)).toThrow();
  });
  it("base64 round trip", () => {
    const big = new Uint8Array(100_000).map((_, i) => i & 255);
    expect(fromBase64(toBase64(big))).toEqual(big);
    expect(toBase64(new TextEncoder().encode("abc"))).toBe("YWJj");
  });
  it("sha256", async () => {
    expect(await sha256(new TextEncoder().encode("abc"))).toBe(
      "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("AES-GCM", () => {
  it("encrypt → decrypt byte for byte, sizes", async () => {
    const { key, nonce, ct } = await encryptFrame(png, aad);
    expect(hexToBytes(key).length).toBe(32);
    expect(hexToBytes(nonce).length).toBe(12);
    expect(ct.length).toBe(png.length + 16);
    expect(await decryptFrame(ct, key, nonce, aad)).toEqual(png);
  });
  it("opts.key/nonce are honored", async () => {
    const o = {
      key: `0x${"11".repeat(32)}` as Hex,
      nonce: `0x${"22".repeat(12)}` as Hex,
    };
    expect(await encryptFrame(png, aad, o)).toMatchObject(o);
  });
  it("wrong key, aad with another k or node_id → null", async () => {
    const { key, nonce, ct } = await encryptFrame(png, aad);
    expect(
      await decryptFrame(ct, `0x${"11".repeat(32)}`, nonce, aad),
    ).toBeNull();
    expect(
      await decryptFrame(ct, key, nonce, encodeAad("job_1", 4, "0xabc")),
    ).toBeNull();
    expect(
      await decryptFrame(ct, key, nonce, encodeAad("job_1", 3, "0xdef")),
    ).toBeNull();
  });
});

describe("merkleRoot", () => {
  const a = `0x${"aa".repeat(32)}` as Hex;
  const b = `0x${"bb".repeat(32)}` as Hex;
  const c = `0x${"cc".repeat(32)}` as Hex;
  const pair = (l: Hex, r: Hex) =>
    sha256(Uint8Array.from([...hexToBytes(l), ...hexToBytes(r)]));
  it("leaf not 32 bytes → throw", async () => {
    await expect(merkleRoot([a, "0xaabb"])).rejects.toThrow();
    await expect(merkleRoot([`0x${"aa".repeat(33)}`])).rejects.toThrow();
  });
  it("0, 1, 2, 3 leaves", async () => {
    expect(await merkleRoot([])).toBe(z(32));
    expect(await merkleRoot([a])).toBe(a);
    expect(await merkleRoot([a, b])).toBe(await pair(a, b));
    expect(await merkleRoot([a, b, c])).toBe(
      await pair(await pair(a, b), await pair(c, c)),
    );
  });
});

describe("verifyFrame", () => {
  async function make() {
    const { key, nonce, ct } = await encryptFrame(png, aad);
    const base = {
      ct,
      nonce,
      aad,
      preimage: key,
      payment_hash: await sha256(hexToBytes(key)),
      ref_png: new Uint8Array(),
      tile_png: new Uint8Array(),
      x: 0,
      y: 0,
    };
    return base;
  }
  it("decrypted non-PNG is returned in png on SSIM_FAIL", async () => {
    const r = await verifyFrame(await make());
    expect(r.verdict).toBe("SSIM_FAIL");
    expect(r.png).toEqual(png);
  });
  it("HASH_MISMATCH", async () => {
    const r = await verifyFrame({ ...(await make()), payment_hash: z(32) });
    expect(r).toMatchObject({
      verdict: "HASH_MISMATCH",
      ssim: null,
      tile_score: null,
      laplace_ratio: null,
    });
    expect(r.png).toBeUndefined();
  });
  it("GCM_AUTH_FAIL (wrong aad and corrupt ct)", async () => {
    const m = await make();
    expect(
      (await verifyFrame({ ...m, aad: encodeAad("job_1", 9, "0xabc") }))
        .verdict,
    ).toBe("GCM_AUTH_FAIL");
    const bad = m.ct.slice();
    bad[0] = bad[0]! ^ 1;
    for (const r of [
      await verifyFrame({ ...m, aad: encodeAad("job_1", 9, "0xabc") }),
      await verifyFrame({ ...m, ct: bad }),
      await verifyFrame({ ...m, nonce: "0xzz" }),
    ]) {
      expect(r).toMatchObject({
        verdict: "GCM_AUTH_FAIL",
        ssim: null,
        tile_score: null,
        laplace_ratio: null,
      });
      expect(r.png).toBeUndefined();
    }
  });
  it("decryptFrame: 20-byte key and corrupt nonce → null", async () => {
    const { key, nonce, ct } = await encryptFrame(png, aad);
    expect(
      await decryptFrame(ct, `0x${"11".repeat(20)}`, nonce, aad),
    ).toBeNull();
    expect(await decryptFrame(ct, key, "0xzz" as Hex, aad)).toBeNull();
  });
});

describe("known-answer AES-256-GCM", () => {
  // NIST/McGrew-Viega Test Case 15 (256-bit key, 96-bit IV, no AAD); with AAD the tag was checked against node:crypto
  const key = `0x${"feffe9928665731c6d6a8f9467308308".repeat(2)}` as Hex;
  const nonce: Hex = "0xcafebabefacedbaddecaf888";
  const pt = hexToBytes(
    "0xd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b391aafd255",
  );
  const body =
    "522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662898015ad";
  it("empty aad: ct‖tag = published vector", async () => {
    const { ct } = await encryptFrame(pt, "", { key, nonce });
    expect(bytesToHex(ct)).toBe(`0x${body}b094dac5d93471bdec1a502270e3cc6c`);
  });
  it("non-empty aad: ct‖tag byte for byte, corrupted tag/aad → null", async () => {
    const { ct } = await encryptFrame(pt, aad, { key, nonce });
    expect(bytesToHex(ct)).toBe(`0x${body}59729f75be663949df95dd5cb2fb6766`);
    expect(await decryptFrame(ct, key, nonce, aad)).toEqual(pt);
    const bad = ct.slice();
    bad[bad.length - 1] = ct[ct.length - 1]! ^ 1;
    expect(await decryptFrame(bad, key, nonce, aad)).toBeNull();
    expect(await decryptFrame(ct, key, nonce, `${aad}x`)).toBeNull();
  });
});

describe("AC-1: real paid Pudge pair", () => {
  const pair = JSON.parse(
    readFileSync(
      new URL("../../fnn/fixtures/live/paid-pair.json", import.meta.url),
      "utf8",
    ),
  ) as { payment_preimage: Hex; payment_hash: Hex; hash_algorithm: string };
  it("sha256(preimage) = payment_hash", async () => {
    expect(pair.hash_algorithm).toBe("sha256");
    expect(await sha256(hexToBytes(pair.payment_preimage))).toBe(
      pair.payment_hash,
    );
  });
  it("frame encrypts with the real preimage; wrong preimage → null", async () => {
    const key = pair.payment_preimage;
    const { nonce, ct } = await encryptFrame(png, aad, { key });
    expect(await decryptFrame(ct, key, nonce, aad)).toEqual(png);
    expect(await decryptFrame(ct, pair.payment_hash, nonce, aad)).toBeNull();
  });
});
