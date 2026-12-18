import { JOB_ID_RE } from "./constants.ts";
import type { WorkerMessage } from "./types.ts";

const isHex = (v: unknown): boolean =>
  typeof v === "string" && /^0x(?:[0-9a-f]{2})+$/.test(v);
const isJobId = (v: unknown): boolean =>
  typeof v === "string" && JOB_ID_RE.test(v);
const isStr = (v: unknown): boolean => typeof v === "string";
const isInt = (v: unknown): boolean =>
  Number.isInteger(v) && (v as number) >= 0;
const isMs = (v: unknown): boolean =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;
const isWorker = (v: unknown): boolean =>
  v === "w1" || v === "w2" || v === "w3";

// Field → check; the key set is exact (an extra field means not a worker message); optional fields go in `optional`.
const optional: Partial<
  Record<WorkerMessage["type"], Record<string, (v: unknown) => boolean>>
> = {
  frame_ready: { render_ms: isMs, encrypt_ms: isMs },
};

const shapes: Record<
  WorkerMessage["type"],
  Record<string, (v: unknown) => boolean>
> = {
  hello: { worker: isWorker, node_id: isHex, token: isStr },
  frame_ready: {
    job_id: isJobId,
    k: isInt,
    nonce: isHex,
    aad: isStr,
    invoice: isStr,
  },
  frame_error: { job_id: isJobId, k: isInt, error: isStr },
};

/** Shape check for incoming worker messages (WS /ws/worker). */
export function isWorkerMessage(x: unknown): x is WorkerMessage {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return false;
  const o = x as Record<string, unknown>;
  if (typeof o.type !== "string" || !Object.hasOwn(shapes, o.type))
    return false;
  const shape = shapes[o.type as WorkerMessage["type"]];
  const opt = optional[o.type as WorkerMessage["type"]] ?? {};
  const all = { ...shape, ...opt };
  const keys = Object.keys(o).filter((key) => key !== "type");
  return (
    keys.every((key) => Object.hasOwn(all, key) && all[key]!(o[key])) &&
    Object.keys(shape).every((key) => keys.includes(key))
  );
}
