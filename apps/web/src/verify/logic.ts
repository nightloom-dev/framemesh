import type { Hex, Shannons, Verdict, VerifyResult } from '@framemesh/protocol';
import { formatCkb } from '../format.ts';
import type { Attempt } from '../state/job.ts';

export type CellState = 'assigned' | 'encrypted' | 'paid' | 'verified' | 'failed';

/** The browser verdict overrides the server one, but only for a paid attempt (the cache lives across replays). */
export function cellVerdict(a: Attempt, browser?: Verdict): Verdict | undefined {
  return (a.preimage ? browser : undefined) ?? a.verdict;
}

export function cellState(a: Attempt, browser?: Verdict): CellState {
  const v = cellVerdict(a, browser);
  if (v) return v === 'PASS' ? 'verified' : 'failed';
  if (a.cb) return 'failed';
  if (a.preimage) return 'paid';
  return a.payment_hash ? 'encrypted' : 'assigned';
}

/** Browser and server verdicts disagree (both known and different). */
export function verdictMismatch(browser?: Verdict, server?: Verdict): boolean {
  return browser !== undefined && server !== undefined && browser !== server;
}

/** Frames in the job according to events: max k + 1 (events do not carry the job size). */
export function framesSeen(frames: Record<number, Attempt[]>): number {
  const ks = Object.keys(frames).map(Number);
  return ks.length ? Math.max(...ks) + 1 : 0;
}

/**
 * Progress by the current attempt of each frame. done means a browser PASS verdict only (the server one is not trusted:
 * "verified" means verified here); failed means a paid frame the browser could not check (refs, network).
 * The total is `framesSeen`.
 */
export function progress(frames: Record<number, Attempt[]>, check: (h: Hex) => { result?: { verdict: Verdict }; error?: string } | undefined) {
  const ks = Object.keys(frames).map(Number);
  let done = 0;
  let failed = 0;
  for (const k of ks) {
    const a = frames[k]!.at(-1)!;
    const c = a.preimage && a.payment_hash ? check(a.payment_hash) : undefined;
    if (c?.result?.verdict === 'PASS') done++;
    else if (c?.error && !c.result) failed++;
  }
  return { done, failed, total: framesSeen(frames) };
}

/** PNG of the first frame the browser decrypted and checked (PASS on the current attempt): the player poster without fetching result files. */
export function posterPng(frames: Record<number, Attempt[]>, check: (h: Hex) => VerifyResult | undefined): Uint8Array | undefined {
  for (const k of Object.keys(frames).map(Number).sort((a, b) => a - b)) {
    const a = frames[k]!.at(-1)!;
    const r = a.preimage && a.payment_hash ? check(a.payment_hash) : undefined;
    if (r?.verdict === 'PASS' && r.png) return r.png;
  }
  return undefined;
}

/** Width and height from the PNG header (IHDR is the first chunk, bytes 16–23); null if not a PNG. Pixels are not decoded. */
export function pngSize(png: Uint8Array): { width: number; height: number } | null {
  if (png.length < 24 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return null;
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/** Ciphertext -> w*h RGBA pixels: three bytes per pixel, spread evenly across ct. */
export function mosaicPixels(ct: Uint8Array, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  if (ct.length === 0) return out;
  for (let i = 0; i < w * h; i++) {
    const at = Math.floor((i * ct.length) / (w * h));
    for (let c = 0; c < 3; c++) out[i * 4 + c] = ct[(at + c) % ct.length]!;
    out[i * 4 + 3] = 255;
  }
  return out;
}

export interface PaymentRow {
  key: string;
  k: number;
  worker: string;
  ckb: string;
  /** attempt fee, shannons */
  fee: Shannons | undefined;
  payment_ms: number | undefined;
  /** null while the browser check is not finished */
  hashOk: boolean | null;
  /** browser verdict, or the server one until it exists */
  verdict: Verdict | undefined;
  ssim: number | null | undefined;
  tile: number | null | undefined;
}

/** One row per paid attempt; metrics come from the browser, or from the server until those exist. */
export function paymentRows(
  frames: Record<number, Attempt[]>,
  check: (h: Hex) => VerifyResult | undefined,
): PaymentRow[] {
  const rows: PaymentRow[] = [];
  for (const k of Object.keys(frames).map(Number).sort((a, b) => a - b)) {
    for (const a of frames[k]!) {
      if (!a.preimage || !a.payment_hash) continue;
      const r = check(a.payment_hash);
      rows.push({
        key: `${k}:${a.payment_hash}`,
        k,
        worker: a.worker,
        ckb: formatCkb(a.fee ?? 0),
        fee: a.fee,
        payment_ms: a.payment_ms,
        hashOk: r ? r.verdict !== 'HASH_MISMATCH' : null,
        verdict: r?.verdict ?? a.verdict,
        ssim: r ? r.ssim : a.ssim,
        tile: r ? r.tile_score : a.tile_score,
      });
    }
  }
  return rows;
}
