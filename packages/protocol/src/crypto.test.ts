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

describe("форматы", () => {
  it("aad и description", () => {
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
  it("base64 туда-обратно", () => {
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
  it("encrypt → decrypt побайтно, размеры", async () => {
    const { key, nonce, ct } = await encryptFrame(png, aad);
    expect(hexToBytes(key).length).toBe(32);
    expect(hexToBytes(nonce).length).toBe(12);
    expect(ct.length).toBe(png.length + 16);
    expect(await decryptFrame(ct, key, nonce, aad)).toEqual(png);
  });
  it("opts.key/nonce уважаются", async () => {
    const o = {
      key: `0x${"11".repeat(32)}` as Hex,
      nonce: `0x${"22".repeat(12)}` as Hex,
    };
    expect(await encryptFrame(png, aad, o)).toMatchObject(o);
  });
  it("чужой ключ, aad с другим k или node_id → null", async () => {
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
  it("лист не 32 байта → throw", async () => {
    await expect(merkleRoot([a, "0xaabb"])).rejects.toThrow();
    await expect(merkleRoot([`0x${"aa".repeat(33)}`])).rejects.toThrow();
  });
  it("0, 1, 2, 3 листа", async () => {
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
  it("расшифрованный не-PNG возвращается в png при SSIM_FAIL", async () => {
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
  it("GCM_AUTH_FAIL (чужой aad и битый ct)", async () => {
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
  it("decryptFrame: ключ 20 байт и битый nonce → null", async () => {
    const { key, nonce, ct } = await encryptFrame(png, aad);
    expect(
      await decryptFrame(ct, `0x${"11".repeat(20)}`, nonce, aad),
    ).toBeNull();
    expect(await decryptFrame(ct, key, "0xzz" as Hex, aad)).toBeNull();
  });
});
