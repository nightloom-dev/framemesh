import type { Hex } from '@framemesh/protocol';
import { FnnRangeError, FnnShapeError } from './errors.ts';

/** Node RPC numbers are `0x`-hex quantities (`0x{:x}`, no padding). Returns bigint. */
export function readQuantity(v: unknown, path: string): bigint {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]+$/.test(v)) throw new FnnShapeError(`${path}: not a hex quantity`);
  return BigInt(v);
}

/** Quantity as a safe integer (shannons, counts, ms). Above 2^53 is an error, not a rounding. */
export function readSafeInt(v: unknown, path: string): number {
  const b = readQuantity(v, path);
  if (b > BigInt(Number.MAX_SAFE_INTEGER)) throw new FnnRangeError(`${path}: ${b} is above 2^53`);
  return Number(b);
}

export function writeQuantity(n: number, path: string): string {
  if (!Number.isSafeInteger(n) || n < 0) throw new FnnRangeError(`${path}: not a non-negative safe integer`);
  return `0x${n.toString(16)}`;
}

/** Hex of `bytes` bytes; accepts with or without `0x`, any case; returns the contract's Hex. */
export function readHex(v: unknown, path: string, bytes: number): Hex {
  if (typeof v !== 'string') throw new FnnShapeError(`${path}: not a string`);
  const s = (v.startsWith('0x') || v.startsWith('0X') ? v.slice(2) : v).toLowerCase();
  if (!/^[0-9a-f]*$/.test(s) || s.length !== bytes * 2) throw new FnnShapeError(`${path}: not ${bytes} bytes of hex`);
  return `0x${s}`;
}

export const readNodeId = (v: unknown, path: string): Hex => readHex(v, path, 33);
export const readHash = (v: unknown, path: string): Hex => readHex(v, path, 32);

/** Request side: the node prints pubkeys without `0x`; we send them the same way. */
export const pubkeyOnWire = (id: Hex): string => readNodeId(id, 'node_id').slice(2);

// --- shape helpers for hand-written response checks ---
export type Obj = Record<string, unknown>;
export function readObj(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new FnnShapeError(`${path}: not an object`);
  return v as Obj;
}
export function readArr(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) throw new FnnShapeError(`${path}: not an array`);
  return v;
}
export function readStr(v: unknown, path: string): string {
  if (typeof v !== 'string') throw new FnnShapeError(`${path}: not a string`);
  return v;
}
export const readBool = (v: unknown, path: string): boolean => {
  if (typeof v !== 'boolean') throw new FnnShapeError(`${path}: not a boolean`);
  return v;
};
/** Optional field: absent or null gives null. */
export const opt = <T>(v: unknown, f: (v: unknown) => T): T | null => (v === undefined || v === null ? null : f(v));
