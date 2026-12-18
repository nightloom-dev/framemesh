import { hexToBytes, sha256, type Hex, type RgbaImage, type VerifyResult } from '@framemesh/protocol';
import type { Attempt } from '../state/job.ts';
import { FAIL_TEXT } from './rogue.ts';

/** Which attempt to show: the selected one if it exists, otherwise the current (latest) one. */
export function shownAttempt(list: Attempt[], picked: number | null): number {
  return picked !== null && picked >= 0 && picked < list.length ? picked : list.length - 1;
}

/** sha256(preimage) === payment_hash, computed in the browser. Garbage hex counts as a mismatch. */
export async function sha256Matches(preimage: Hex, payment_hash: Hex): Promise<boolean> {
  try {
    return (await sha256(hexToBytes(preimage))).toLowerCase() === payment_hash.toLowerCase();
  } catch {
    return false;
  }
}

/** Crops size×size RGBA with the top-left corner at (x, y); pixels beyond the frame edge are transparent. */
export function cropRgba(img: RgbaImage, x: number, y: number, size: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4);
  for (let row = 0; row < size; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= img.height) continue;
    const x0 = Math.max(0, x);
    const x1 = Math.min(img.width, x + size);
    if (x1 <= x0) continue;
    out.set(img.data.subarray((sy * img.width + x0) * 4, (sy * img.width + x1) * 4), (row * size + (x0 - x)) * 4);
  }
  return out;
}

/** Show the browser result only for a paid attempt (the cache outlives playbacks). */
export function paidResult(a: Attempt | undefined, result: VerifyResult | undefined): VerifyResult | undefined {
  return a?.preimage ? result : undefined;
}

/** Escape closes the panel. */
export const isEscape = (e: { key: string }): boolean => e.key === 'Escape';

export type CheckId = 'gcm' | 'sha' | 'ssim' | 'tile';
export interface Check {
  id: CheckId;
  name: string;
  state: 'pass' | 'fail' | 'skip';
  /** for skip: "Skipped: …" */
  note?: string;
}

/** Check order in verifyFrame: SHA-256 → AES-GCM → SSIM → secret tile; the list is in display order. code is the failure verdict. */
const STAGES: { id: CheckId; name: string; code: keyof typeof FAIL_TEXT }[] = [
  { id: 'sha', name: 'SHA-256(preimage) = payment hash', code: 'HASH_MISMATCH' },
  { id: 'gcm', name: 'Decryption, AES-256-GCM', code: 'GCM_AUTH_FAIL' },
  { id: 'ssim', name: 'Whole frame, SSIM', code: 'SSIM_FAIL' },
  { id: 'tile', name: 'Secret tile', code: 'TILE_FAIL' },
];
const FAIL_STAGE: Record<string, number> = { HASH_MISMATCH: 0, GCM_AUTH_FAIL: 1, SSIM_FAIL: 2, TILE_FAIL: 3, PASS: 4 };

/**
 * Frame checks. verdict is the browser one, or the server one until it exists; shaOk is a direct SHA-256 computation
 * (overrides the verdict). Checks after the first failure are skip ("Skipped: <failed check> failed"); without a verdict all skip.
 */
export function frameChecks(verdict: string | undefined, shaOk: boolean | null, paid: boolean): Check[] {
  const stage = verdict === undefined ? -1 : (FAIL_STAGE[verdict] ?? 4);
  const failAt = shaOk === false ? 0 : stage;
  const ran = (i: number) => (verdict !== undefined && i <= failAt) || (i === 0 && shaOk !== null);
  const failed = STAGES[failAt]?.name;
  const out = STAGES.map(({ id, name }, i): Check => {
    if (ran(i)) return { id, name, state: i === failAt && failAt < 4 ? 'fail' : 'pass' };
    const why = failAt >= 0 && i > failAt ? `${failed} failed` : paid ? 'not checked yet' : 'frame not paid yet';
    return { id, name, state: 'skip', note: `Skipped: ${why}` };
  });
  return [out[1]!, out[0]!, out[2]!, out[3]!];
}

/**
 * Check summary line without protocol terms: "All checks passed", "1 of 4 passed", "Checking…", "Not paid yet".
 * reason is the rejection in words ("wrong key"), shown in the Inspector header next to the frame number.
 */
export function checksSummary(c: Check[], paid: boolean): { state: Check['state']; text: string; reason?: string } {
  const fail = c.find((x) => x.state === 'fail');
  const passed = c.filter((x) => x.state === 'pass').length;
  if (fail) return { state: 'fail', text: `${passed} of ${c.length} passed`, reason: FAIL_TEXT[STAGES.find((s) => s.id === fail.id)!.code] };
  if (passed === c.length) return { state: 'pass', text: 'All checks passed' };
  return { state: 'skip', text: paid ? 'Checking…' : 'Not paid yet' };
}

/** Note about a frame re-render: which attempt to jump to. null when there is only one attempt. */
export function attemptNote(list: Attempt[], i: number): { text: string; target: number; button: string } | null {
  if (list.length < 2 || !list[i]) return null;
  const w = (j: number) => list[j]!.worker.toUpperCase();
  if (i < list.length - 1) return { text: `Recomputed by ${w(list.length - 1)}`, target: list.length - 1, button: `Show ${w(list.length - 1)}'s frame` };
  return { text: `Recomputed after ${w(i - 1)}'s frame was rejected`, target: i - 1, button: `Show ${w(i - 1)}'s frame` };
}
