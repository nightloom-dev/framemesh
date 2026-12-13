import type { WorkerMessage } from './types.ts';

const isHex = (v: unknown): boolean => typeof v === 'string' && /^0x(?:[0-9a-f]{2})+$/.test(v);
const isJobId = (v: unknown): boolean => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const isStr = (v: unknown): boolean => typeof v === 'string';
const isInt = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;
const isWorker = (v: unknown): boolean => v === 'w1' || v === 'w2' || v === 'w3';

// Поле → проверка; набор ключей точный (лишнее поле = не сообщение воркера).
const shapes: Record<WorkerMessage['type'], Record<string, (v: unknown) => boolean>> = {
  hello: { worker: isWorker, node_id: isHex, token: isStr },
  frame_ready: { job_id: isJobId, k: isInt, nonce: isHex, aad: isStr, invoice: isStr },
  frame_error: { job_id: isJobId, k: isInt, error: isStr },
};

/** Проверка формы входящего от воркера (WS /ws/worker). */
export function isWorkerMessage(x: unknown): x is WorkerMessage {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  const o = x as Record<string, unknown>;
  if (typeof o.type !== 'string' || !Object.hasOwn(shapes, o.type)) return false;
  const shape = shapes[o.type as WorkerMessage['type']];
  const keys = Object.keys(o).filter((key) => key !== 'type');
  const e = Object.entries(shape);
  return keys.length === e.length && e.every(([key, ok]) => Object.hasOwn(o, key) && ok(o[key]));
}
