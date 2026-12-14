import { randomBytes } from 'node:crypto';
import { DEMO_SCENES, bytesToHex, encodeAad, invoiceDescription } from '@framemesh/protocol';
import type { AssignMessage, Hex, RogueMode, Shannons, WorkerId, WorkerMessage } from '@framemesh/protocol';
import * as fnnPackage from '@framemesh/fnn';
import type { Fnn } from '@framemesh/fnn';
import type { Renderer } from './renderer.ts';
import { MAX_SEED, inRange, validRes } from './limits.ts';
import { produceFrame, sealFrame } from './rogue.ts';

export interface WorkerOptions {
  worker: WorkerId;
  token: string;
  /** HTTP base of the coordinator; the WebSocket URL is derived from it. */
  coordinatorUrl: string;
  /** This worker's own Fiber node. */
  fnn: Fnn;
  renderer: Renderer;
  /** Fallback frame price when `assign` carries none. */
  price: Shannons;
  WebSocket?: new (url: string) => WebSocket;
  fetch?: typeof fetch;
  log?: (line: string) => void;
  /** Reconnect backoff in ms: doubles from `initial` up to `max`. */
  backoff?: { initial: number; max: number };
}

export interface Worker {
  start(): void;
  /** Closes the socket, aborts the frame in progress, clears timers. */
  stop(): void;
  /** Resolves when no frame run is still unwinding (including aborted ones). */
  whenIdle(): Promise<void>;
}

interface Run { job_id: string; k: number; ac: AbortController }

const JOB_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ROGUE: readonly unknown[] = ['garbage', 'upscale', 'wrong_key', null];

/** `null`: not even answerable (no usable job id and frame index). `error`: answer with frame_error, render nothing. */
function parseAssign(m: Record<string, unknown>): { a: AssignMessage; price?: Shannons; error?: string } | null {
  const { job_id, k, seed_k, spp, res, scene, price } = m;
  if (typeof job_id !== 'string' || !JOB_ID.test(job_id) || !inRange(k, 0, Number.MAX_SAFE_INTEGER)) return null;
  const a = m as unknown as AssignMessage;
  const bad = (what: string) => ({ a, error: `bad assign: ${what}` });
  if (typeof scene !== 'string' || (scene !== 'upload' && !DEMO_SCENES.some((s) => s.scene_id === scene))) return bad('scene');
  if (!inRange(seed_k, 0, MAX_SEED)) return bad('seed');
  if (!inRange(spp, 1, Number.MAX_SAFE_INTEGER)) return bad('samples');
  if (!validRes(res as Record<string, unknown> | null)) return bad('resolution');
  if (price !== undefined && !inRange(price, 1, Number.MAX_SAFE_INTEGER)) return bad('price');
  return { a, price: price as Shannons | undefined };
}

/** The error classes `@framemesh/fnn` exports, derived from the package so the list cannot drift, plus the built-ins a fetch can throw. */
const KNOWN_ERROR_NAMES: ReadonlySet<string> = new Set([
  ...(Object.values(fnnPackage) as unknown[])
    .filter((v): v is new (...a: never[]) => Error => typeof v === 'function' && v.prototype instanceof Error)
    .map((c) => c.name),
  'Error', 'TypeError', 'RangeError', 'AbortError', 'TimeoutError',
]);

/** JSON-RPC reserved error codes (-32768..-32000: what fnn answers, e.g. -32000, -32601, -32602), and 0, the client's code for a non-numeric one. */
const validRpcCode = (c: unknown): c is number => typeof c === 'number' && Number.isInteger(c) && (c === 0 || (c >= -32768 && c <= -32000));

/** A node error reduced to its name or code: the node's own text may echo the request, and so the key. */
function nodeErrorLabel(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  if (validRpcCode(code)) return String(code);
  return e instanceof Error && KNOWN_ERROR_NAMES.has(e.name) ? e.name : 'unknown';
}

export function createWorker(o: WorkerOptions): Worker {
  const log = o.log ?? (() => {});
  const Ws = o.WebSocket ?? globalThis.WebSocket;
  const doFetch = o.fetch ?? globalThis.fetch;
  const base = o.coordinatorUrl.replace(/\/+$/, '');
  const wsUrl = `${base.replace(/^http/, 'ws')}/ws/worker`;
  const { initial, max } = o.backoff ?? { initial: 1000, max: 30_000 };

  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = true;
  let delay = initial;
  let nodeId: Hex | null = null;
  let rogue: RogueMode | null = null;
  let current: Run | null = null;
  const runs = new Set<Promise<void>>();

  const send = (ws: WebSocket, msg: WorkerMessage): void => {
    if (socket === ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  };
  const abortCurrent = (): void => {
    current?.ac.abort();
    current = null;
  };

  function connect(): void {
    timer = null;
    const ws = new Ws(wsUrl);
    socket = ws;
    ws.addEventListener('open', () => void onOpen(ws));
    ws.addEventListener('message', (e) => onMessage(ws, (e as MessageEvent).data));
    ws.addEventListener('close', () => onClose(ws));
    ws.addEventListener('error', () => log('socket error'));
  }

  async function onOpen(ws: WebSocket): Promise<void> {
    try {
      nodeId ??= (await o.fnn.node_info()).node_id;
    } catch (e) {
      log(`node_info failed: ${(e as Error).message}`);
      ws.close();
      return;
    }
    if (socket !== ws) return;
    delay = initial;
    send(ws, { type: 'hello', worker: o.worker, node_id: nodeId, token: o.token });
    log('connected, hello sent');
  }

  function onClose(ws: WebSocket): void {
    if (socket !== ws) return;
    socket = null;
    rogue = null; // the coordinator sends the mode again after hello
    abortCurrent(); // the coordinator re-queues the frame
    if (stopped) return;
    log(`socket closed, reconnecting in ${delay} ms`);
    timer = setTimeout(connect, delay);
    delay = Math.min(delay * 2, max);
  }

  function onMessage(ws: WebSocket, data: unknown): void {
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(String(data));
    } catch {
      return log('ignored a non-JSON message');
    }
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return log('ignored a malformed message');
    if (m.type === 'assign') {
      const p = parseAssign(m);
      if (!p) return log('ignored a malformed assign');
      const { a } = p;
      const refuse = p.error ?? (nodeId ? null : 'worker not ready: node id unknown');
      if (refuse) {
        log(`assign ${a.job_id}:${a.k} refused: ${refuse}`);
        send(ws, { type: 'frame_error', job_id: a.job_id, k: a.k, error: refuse });
        return;
      }
      if (current) {
        send(ws, { type: 'frame_error', job_id: a.job_id, k: a.k, error: 'worker busy: a frame is already in progress' });
        return;
      }
      const run: Run = { job_id: a.job_id, k: a.k, ac: new AbortController() };
      current = run;
      const p2 = runFrame(ws, a, run, p.price ?? o.price).finally(() => {
        runs.delete(p2);
        if (current === run) current = null;
      });
      runs.add(p2);
    } else if (m.type === 'cancel') {
      if (current && current.job_id === m.job_id) {
        log(`cancel ${current.job_id}`);
        abortCurrent();
      }
    } else if (m.type === 'rogue') {
      if (!ROGUE.includes(m.mode)) return log('ignored a malformed rogue');
      rogue = m.mode as RogueMode | null;
      log(`rogue mode: ${rogue ?? 'off'}`);
    }
  }

  async function runFrame(ws: WebSocket, a: AssignMessage, { ac }: Run, amount: Shannons): Promise<void> {
    const { signal } = ac;
    try {
      log(`assign ${a.job_id}:${a.k}`);
      // The mode is read once, here: a `rogue` message that arrives during this frame applies from the next one.
      const t0 = performance.now();
      const out = await produceFrame(rogue, a, (req) => o.renderer.render(req, signal));
      const render_ms = Math.max(1, Math.round(performance.now() - t0)); // never 0: 0 means "not reported"
      signal.throwIfAborted();

      // Fresh preimage and nonce per attempt: the node refuses a payment hash it already has.
      const preimage = bytesToHex(randomBytes(32));
      const aad = encodeAad(a.job_id, a.k, nodeId!);
      const t1 = performance.now();
      const enc = await sealFrame(out, aad, preimage, bytesToHex(randomBytes(12)));
      const encrypt_ms = Math.max(1, Math.round(performance.now() - t1));
      signal.throwIfAborted();

      // try/catch, not `.catch`: a synchronous throw takes the same labelling path as a rejection.
      let invoice;
      try {
        invoice = await o.fnn.new_invoice({
          amount,
          currency: 'Fibt',
          payment_preimage: preimage,
          hash_algorithm: 'sha256',
          description: invoiceDescription(a.job_id, a.k),
        });
      } catch (e) {
        throw new Error(`invoice failed: ${nodeErrorLabel(e)}`, { cause: e });
      }
      signal.throwIfAborted();

      const res = await doFetch(`${base}/api/frames/${encodeURIComponent(a.job_id)}/${a.k}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${o.token}`, 'Content-Type': 'application/octet-stream' },
        body: enc.ct as Uint8Array<ArrayBuffer>,
        signal,
      });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`upload rejected: HTTP ${res.status}`);
      signal.throwIfAborted();

      send(ws, { type: 'frame_ready', job_id: a.job_id, k: a.k, nonce: enc.nonce, aad, invoice: invoice.invoice_address, render_ms, encrypt_ms });
      log(`frame_ready ${a.job_id}:${a.k}`);
    } catch (e) {
      if (signal.aborted) return;
      const error = e instanceof Error ? e.message : 'unknown error';
      log(`frame ${a.job_id}:${a.k} failed: ${error}`);
      send(ws, { type: 'frame_error', job_id: a.job_id, k: a.k, error });
    }
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      delay = initial;
      connect();
    },
    stop() {
      stopped = true;
      rogue = null;
      if (timer) clearTimeout(timer);
      timer = null;
      abortCurrent();
      const ws = socket;
      socket = null;
      ws?.close();
    },
    async whenIdle() {
      await Promise.allSettled([...runs]);
    },
  };
}
