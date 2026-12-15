// Network shell of the job engine: HTTP API (SPEC 6.1) and the two WebSockets (6.2, 6.3) on one node:http server.
// Workers and browsers are untrusted: every input is checked here before the engine sees it
// (docs/modules/coordinator-http.md).
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createServer, STATUS_CODES } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex, Readable } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { DEFAULT_JOB_FRAMES, DEMO_SCENES, ROGUE_MODES, WORKER_IDS, isWorkerMessage } from '@framemesh/protocol';
import type {
  AnchorInfo,
  AnchorResponse,
  ApiError,
  CoordinatorMessage,
  CreateJobResponse,
  DemoSceneId,
  FrameRefs,
  Hex,
  JobControlResponse,
  JobEvent,
  HealthResponse,
  JobInfo,
  NetworkInfo,
  RogueMode,
  Shannons,
  RogueRequest,
  WorkerId,
} from '@framemesh/protocol';
import { bindBlobs, MAX_BLOB_BYTES } from './blobs.ts';
import type { FrameBlobs } from './blobs.ts';
import { createCoordinator } from './core.ts';
import type { Coordinator, Payments, Ports } from './core.ts';
import { createBalancesPublisher } from './balances.ts';
import { JOB_ID } from './ids.ts';
import { clientKey } from './limits.ts';
import type { RateLimiter } from './limits.ts';
import { createNetworkReader } from './network.ts';
import type { NetworkReaderOptions } from './network.ts';
import { canPayPrice, MAX_INVOICE_CHARS } from './payments.ts';
import type { FrameReferences } from './payments.ts';
import type { RefsJob } from './refs.ts';
import { RESPONSE_IDLE_MS } from './output.ts';
import { MAX_UPLOAD_FRAMES, parseUpload, UploadError } from './upload.ts';
import type { ParsedUpload, UploadStore } from './upload.ts';
import type { Output } from './output.ts';

/** Where an uploaded scene (.blend) is read from; uploads are another task. */
export interface SceneStore {
  open(job_id: string): Promise<{ size: number; body: Readable } | undefined>;
}

export interface ApiOptions {
  /** the payment agent (or a fake); the shell ties blobs to payment hashes around its `check` */
  payments: Payments;
  /** engine port: references prepared before `assign` is sent */
  references: Ports['references'];
  /** references read by the HTTP route after `frame_paid` */
  refs: FrameReferences;
  blobs: FrameBlobs;
  /** output.zip and output.mp4 of done jobs (output.ts); without it the routes are 404 */
  output?: Output;
  scenes?: SceneStore;
  /** where uploaded .blend files are written; without it multipart is refused with 415 */
  uploads?: Pick<UploadStore, 'save' | 'remove'>;
  /** `POST /api/jobs` answers 429 when it says no; without it there is no limit */
  rateLimit?: RateLimiter;
  /** false = `/api/demo/rogue` does not exist (404 like any unknown path); default true */
  rogueRoute?: boolean;
  /** an armed mode nobody used is cleared after this long; default `ROGUE_IDLE_MS` */
  rogueIdleMs?: number;
  /** a frame blob response that stays idle this long is cut; default `RESPONSE_IDLE_MS` */
  blobIdleMs?: number;
  /** the client address for `rateLimit` is the last X-Forwarded-For entry (set by the reverse proxy), not the socket peer */
  trustProxy?: boolean;
  /** jobs waiting in the queue at most (SPEC 6.4); one more is refused with 503; default 16 */
  maxQueuedJobs?: number;
  tokens: Record<WorkerId, string>;
  /** node id of each worker's Fiber node: `hello` must name it */
  workerNodes: Record<WorkerId, Hex>;
  /** default frame price */
  price: Shannons;
  maxFeeShannons: Shannons;
  clock?: { now(): number };
  /** called with the spec of every job just before the engine gets it (the references need scene, spp, res and seed) */
  jobCreated?: (job_id: string, spec: RefsJob) => void;
  /** called when the job is cancelled or has ended (done, failed): its renders may stop; its prepared references stay readable until `jobForgotten` */
  jobEnded?: (job_id: string) => void;
  /** called once, `refsKeepMs` after the job ended: the references of the job may be dropped (the server drops its own copies at the same time) */
  jobForgotten?: (job_id: string) => void;
  /** default 10 min: payments in flight and the browser's last reads of an ended job still need its references */
  refsKeepMs?: number;
  log?: (msg: string, err?: unknown) => void;
  /** milliseconds; tests shorten them */
  heartbeatMs?: number;
  helloTimeoutMs?: number;
  /** seed base: an integer in [0, maxExclusive); tests pin the ends of the range */
  drawSeed?: (maxExclusive: number) => number;
  /** the Fiber nodes behind /api/network, /api/health and the `balances` events; without it those do not exist */
  fiber?: Omit<NetworkReaderOptions, 'clock' | 'workerConnected' | 'log'>;
  /** a browser socket with more unsent bytes than this is dropped */
  maxBufferedBytes?: number;
  /** L1 anchor (docs/modules/coordinator-l1-impl.md); without it `POST /api/jobs/:id/anchor` answers 503 */
  anchors?: {
    anchor(job_id: string, history: JobEvent[]): Promise<Hex>;
    status(job_id: string): AnchorInfo | undefined;
  };
  /** Replay recording (docs/modules/coordinator-replay.md); its methods never throw and never wait for the disk */
  replay?: {
    start(spec: { job_id: string; scene: DemoSceneId | 'upload'; frames: number; price: Shannons }): void;
    event(job_id: string, e: JobEvent): void;
    /** the worker's own timings from its frame_ready (ms; 0 = not reported) */
    measured?(job_id: string, k: number, worker: WorkerId, render_ms: number, encrypt_ms: number): void;
    paid(job_id: string, k: number, payment_hash: Hex, blob: Uint8Array | undefined, refs: Promise<FrameRefs>): void;
    /** output.zip / output.mp4 of an ended job for the record folder (see the recorder) */
    output?(job_id: string, kind: 'zip' | 'mp4', bytes: Promise<Uint8Array | undefined>): void;
  };
}

export interface ApiServer {
  listen(port?: number, host?: string): Promise<AddressInfo>;
  /** closes sockets (1001), then the server */
  close(): Promise<void>;
  /** the mode is sent to the worker now and after each of its `hello`; cleared after a circuit breaker */
  setRogue(worker: WorkerId, mode: RogueMode | null, source?: 'request' | 'automatic'): void;
  readonly coordinator: Coordinator;
}

/** Limits are assumptions of this shell (SPEC 6.1 says only "bounded"). */
export const MAX_PRICE_SHANNONS = 1_000_000_000; // 10 CKB per frame
/** Cycles takes a signed 32-bit seed; the engine sends seed + k, so the base stays below 2^31 - frames. */
const MAX_SEED = 2 ** 31 - 1;
const REFS_RETRY_MS = 1000;
const MAX_JSON_BYTES = 4096;
const WORKER_WS_MAX_PAYLOAD = MAX_INVOICE_CHARS * 2; // frame_ready is the largest message: an invoice and a few short fields
const BROWSER_WS_MAX_PAYLOAD = 1024; // browsers send nothing
const MAX_BROWSER_SOCKETS = 256;
/** one job cannot hold the whole pool: anybody can create a job and watch it */
const MAX_BROWSER_SOCKETS_PER_JOB = 32;
const MAX_QUEUED_JOBS = 16;
const MULTIPART = /^multipart\/form-data\s*;/i;
const MAX_UNAUTHENTICATED_SOCKETS = 16;
/** one remote address cannot hold all of them: two silent sockets at most (three workers, three addresses) */
const MAX_UNAUTHENTICATED_PER_ADDRESS = 2;
/** an armed rogue mode that no job has used is cleared after this long (10 min), counted from the arming: a job still queued after that has lost it */
export const ROGUE_IDLE_MS = 600_000;
const MODES: readonly unknown[] = [...ROGUE_MODES, null];

export { JOB_ID };
const FRAME_K = /^(?:0|[1-9]\d{0,5})$/;
export const PAYMENT_HASH = /^0x[0-9a-f]{64}$/;
const WORKERS = WORKER_IDS;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const refuse = (status: number, message: string): never => {
  throw new HttpError(status, message);
};

const digest = (s: string) => createHash('sha256').update(s).digest();
/** log text from a worker: printable ASCII only, short */
const clean = (s: string) => s.replace(/[^\x20-\x7e]/g, '?').slice(0, 200);

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  query: URLSearchParams;
  params: string[];
}
type Handler = (c: Ctx) => void | Promise<void>;

export function createApiServer(o: ApiOptions): ApiServer {
  const log = (msg: string, err?: unknown) => o.log?.(msg, err);
  const heartbeatMs = o.heartbeatMs ?? 15_000;
  const helloTimeoutMs = o.helloTimeoutMs ?? 10_000;
  const maxBuffered = o.maxBufferedBytes ?? 1024 * 1024;

  // ---- workers: tokens, connections, assignments ----
  const tokenDigests = WORKERS.map((w) => [w, digest(o.tokens[w])] as const);
  /** constant time: every token is compared, nothing exits early */
  function workerOfToken(token: string): WorkerId | undefined {
    const d = digest(token);
    let found: WorkerId | undefined;
    for (const [w, td] of tokenDigests) if (timingSafeEqual(d, td)) found = w;
    return found;
  }
  const bearer = (req: IncomingMessage): string | undefined | null => {
    const h = req.headers.authorization;
    if (h === undefined) return undefined;
    return /^Bearer ([\x21-\x7e]{1,512})$/.exec(h)?.[1] ?? null; // null: present but malformed
  };
  const authWorker = (req: IncomingMessage): WorkerId => {
    const t = bearer(req);
    return (t ? workerOfToken(t) : undefined) ?? refuse(401, 'unauthorized');
  };

  const conns = new Map<WorkerId, WebSocket>();
  /** the frame each worker was last sent: PUT and scene only for that one */
  const assigned = new Map<WorkerId, { job: string; k: number; warned?: boolean }>();
  const FINAL = ['done', 'failed', 'cancelled'];
  /** a job that exists and has not ended: only for such a job blobs are taken and pinned */
  const jobLive = (job: string) => {
    const status = engine.info(job)?.status;
    return status !== undefined && !FINAL.includes(status);
  };
  const reader = o.fiber && createNetworkReader({ ...o.fiber, clock: o.clock ?? { now: () => Date.now() }, log: (m) => log(m), workerConnected: (w) => conns.get(w)?.readyState === WebSocket.OPEN });
  const balances = reader && createBalancesPublisher({ read: () => reader.balances(), publish: (id, e) => engine.publish(id, e), log: (m) => log(m) });
  const rogue = new Map<WorkerId, RogueMode>();
  const rogueMsg = (w: WorkerId): CoordinatorMessage => ({ type: 'rogue', mode: rogue.get(w) ?? null });
  const rogueTimers = new Map<WorkerId, NodeJS.Timeout>();
  let closing = false;
  /** `source` is for the log only: a request, or an automatic reset (circuit breaker, idle timeout); never an address */
  const setRogue = (w: WorkerId, mode: RogueMode | null, source: 'request' | 'automatic' = 'request') => {
    if (!MODES.includes(mode)) throw new Error('bad rogue mode');
    const clear = (x: WorkerId) => {
      clearTimeout(rogueTimers.get(x));
      rogueTimers.delete(x);
      if (rogue.delete(x)) log(`rogue mode of ${x} reset (${source})`);
      sendTo(x, rogueMsg(x));
    };
    if (mode) {
      if (closing) return; // no timer may outlive close()
      // one rogue worker at a time: arming another clears the one armed before
      for (const other of [...rogue.keys()]) if (other !== w) clear(other);
      clearTimeout(rogueTimers.get(w));
      rogue.set(w, mode);
      const t = setTimeout(() => setRogue(w, null, 'automatic'), o.rogueIdleMs ?? ROGUE_IDLE_MS);
      t.unref();
      rogueTimers.set(w, t);
      log(`rogue mode of ${w} armed: ${mode} (${source})`);
      sendTo(w, rogueMsg(w));
    } else clear(w);
  };
  const sendTo = (w: WorkerId, msg: CoordinatorMessage) => {
    const ws = conns.get(w);
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  const engine = createCoordinator(
    {
      clock: o.clock ?? { now: () => Date.now() },
      workers: {
        send(w, msg) {
          if (msg.type === 'assign') {
            // a new assignment starts clean: nothing of an earlier one (pending, claimed) is left to be mistaken for it
            o.blobs.release(msg.job_id, msg.k, w);
            assigned.set(w, { job: msg.job_id, k: msg.k });
          }
          else if (msg.type === 'cancel' && assigned.get(w)?.job === msg.job_id) assigned.delete(w);
          sendTo(w, msg);
        },
      },
      payments: o.output ? o.output.wrap(bindBlobs(o.payments, o.blobs)) : bindBlobs(o.payments, o.blobs),
      references: o.references,
      log,
    },
  );

  // ---- HTTP ----
  const send = (res: ServerResponse, status: number, body: string | Uint8Array, type: string) => {
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(status, {
      'Content-Type': type,
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(body);
  };
  const json = <T>(res: ServerResponse, status: number, body: T) => send(res, status, JSON.stringify(body), 'application/json; charset=utf-8');

  /** null: more than `limit` bytes (reading stops) */
  const readBody = (req: IncomingMessage, limit: number) =>
    new Promise<Buffer | null>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let n = 0;
      req.on('data', (c: Buffer) => {
        n += c.length;
        if (n > limit) {
          req.pause();
          resolve(null);
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks, n)));
      req.on('error', reject);
      req.on('close', () => reject(new Error('request aborted')));
    });

  const jobId = (s: string | undefined) => (s !== undefined && JOB_ID.test(s) ? s : refuse(400, 'bad job id'));
  const frameK = (s: string | undefined) => (s !== undefined && FRAME_K.test(s) ? Number(s) : refuse(400, 'bad frame index'));
  /** the only query parameter of the frame and refs routes is `h` */
  const hashParam = (q: URLSearchParams): Hex | undefined => {
    for (const key of q.keys()) if (key !== 'h') refuse(400, 'unknown query parameter');
    const all = q.getAll('h');
    if (all.length > 1) refuse(400, 'repeated query parameter');
    const h = all[0];
    if (h === undefined) return undefined;
    return PAYMENT_HASH.test(h) ? (h as Hex) : refuse(400, 'bad payment hash');
  };
  const noQuery = (q: URLSearchParams) => (q.size ? refuse(400, 'unknown query parameter') : undefined);
  /** attempt of frame k by `?h=` or the latest one */
  const attemptOf = (job: string, k: number, h: Hex | undefined) => {
    const a = h ? engine.attempt(job, h) : engine.latestAttempt(job, k);
    return a && a.k === k ? a : undefined;
  };
  /** the frame (or, without `k`, any frame of the job) must be the token worker's own */
  const assignedTo = (w: WorkerId, job: string, k?: number) => {
    const own = (a?: { job: string; k: number }) => a?.job === job && (k === undefined || a.k === k);
    if (own(assigned.get(w))) return;
    // a frame that another worker holds is answered like a wrong token: the token is not that frame's token
    if (k !== undefined && [...assigned].some(([other, a]) => other !== w && own(a))) refuse(401, 'unauthorized');
    refuse(403, 'frame not assigned to this worker');
  };

  /** references of each attempt, taken once when its frame_paid goes out; the route serves only from here */
  const paidRefs = new Map<Hex, { job: string; k: number; refs: Promise<FrameRefs> }>();
  const lastRetry = new Map<Hex, number>();
  const clock = o.clock ?? { now: () => Date.now() };
  const forgetTimers = new Set<NodeJS.Timeout>();
  /** ids of jobs whose references were dropped: their refs answer 404 */
  const forgotten = new Set<string>();
  /** jobs created and not yet ended: the queue limit counts the queued ones among them */
  const live = new Set<string>();
  const failedLogged = new Set<Hex>();
  const paidByFrame = new Map<string, Hex>();
  /** one PUT per worker at a time: a second one is not buffered */
  const putting = new Set<WorkerId>();

  /**
   * The references of an attempt, taken synchronously with its frame_paid (the implementation returns the tile as it
   * is at the call). A failure is not kept: the entry goes, and the next request for that paid attempt asks once more.
   */
  const takeRefs = (job: string, k: number, hash: Hex) => {
    let refs: Promise<FrameRefs>;
    try {
      refs = Promise.resolve(o.refs.get(job, k));
    } catch (err) {
      refs = Promise.reject(err);
    }
    const entry = { job, k, refs };
    paidRefs.set(hash, entry);
    refs.catch((err) => {
      if (!failedLogged.has(hash)) log(`references of job ${job} frame ${k} failed`, err);
      failedLogged.add(hash);
      if (paidRefs.get(hash) === entry) paidRefs.delete(hash);
    });
    return entry;
  };

  /** the JSON body of a POST: content type, size and syntax are checked here */
  const readJson = async (req: IncomingMessage): Promise<unknown> => {
    if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] ?? '')) refuse(415, 'send application/json');
    const raw = await readBody(req, MAX_JSON_BYTES);
    if (!raw) return refuse(413, 'body too large');
    try {
      return JSON.parse(raw.toString('utf8'));
    } catch {
      return refuse(400, 'body is not JSON');
    }
  };

  const allRoutes: [RegExp, Record<string, Handler>][] = [
    [
      /^\/api\/demo\/rogue$/,
      {
        // SPEC 5.4: the worker defaults to w2; one armed worker at a time; the mode lasts until the first circuit breaker
        // on that worker or `ROGUE_IDLE_MS` after the arming; off with `rogueRoute: false` (ROGUE_ROUTE=0)
        async POST({ req, res, query }) {
          noQuery(query);
          if (closing) return refuse(503, 'server is shutting down');
          // SPEC 6.4: rate limit per IP on this route too (its own bucket); the contract defines no other access check
          if (o.rateLimit && !o.rateLimit.take(`rogue:${clientKey(req, o.trustProxy ?? false)}`)) {
            res.setHeader('Retry-After', '60');
            return refuse(429, 'too many requests, try again later');
          }
          const b = (await readJson(req)) as { worker?: unknown; mode?: unknown } | null;
          if (closing) return refuse(503, 'server is shutting down'); // closing began while the body was read
          const worker = b?.worker ?? 'w2';
          if (!WORKERS.includes(worker as WorkerId)) refuse(400, 'worker must be w1, w2 or w3');
          if (!MODES.includes(b?.mode)) refuse(400, 'mode must be garbage, upscale, wrong_key or null');
          setRogue(worker as WorkerId, b!.mode as RogueMode | null);
          json(res, 200, { worker: worker as WorkerId, mode: b!.mode as RogueMode | null } satisfies RogueRequest);
        },
      },
    ],
    [
      /^\/api\/network$/,
      {
        async GET({ res, query }) {
          noQuery(query);
          if (!reader) return refuse(404, 'not found');
          try {
            json(res, 200, (await reader.network()) satisfies NetworkInfo);
          } catch {
            // the reader logged it (once per computation); nothing of the node's error reaches the log or the body
            json(res, 503, { error: 'node unreachable' } satisfies ApiError);
          }
        },
      },
    ],
    [
      /^\/api\/health$/,
      {
        async GET({ res, query }) {
          noQuery(query);
          if (!reader) return refuse(404, 'not found');
          try {
            const h: HealthResponse = await reader.health();
            json(res, h.ok ? 200 : 503, h);
          } catch {
            json(res, 503, { error: 'health unavailable' } satisfies ApiError);
          }
        },
      },
    ],
    [
      /^\/api\/jobs$/,
      {
        async POST({ req, res, query }) {
          noQuery(query);
          if (o.rateLimit && !o.rateLimit.take(clientKey(req, o.trustProxy ?? false))) {
            res.setHeader('Retry-After', '60');
            return refuse(429, 'too many jobs, try again later');
          }
          checkQueue(); // before any body is read
          if (o.uploads && MULTIPART.test(req.headers['content-type'] ?? '')) {
            try {
              return json(res, 200, (await createJob(undefined, await parseUpload(req, clientKey(req, o.trustProxy ?? false)))) satisfies CreateJobResponse);
            } catch (err) {
              if (err instanceof UploadError) {
                if (err.status === 503) res.setHeader('Retry-After', '5');
                refuse(err.status, err.message);
              }
              throw err;
            }
          }
          json(res, 200, (await createJob(await readJson(req))) satisfies CreateJobResponse);
        },
      },
    ],
    [
      /^\/api\/jobs\/([^/]+)$/,
      {
        GET({ res, params, query }) {
          noQuery(query);
          const info = engine.info(jobId(params[0]));
          const anchor = info && o.anchors?.status(info.job_id);
          json(res, info ? 200 : 404, info ? ((anchor ? { ...info, anchor } : info) satisfies JobInfo) : ({ error: 'job not found' } satisfies ApiError));
        },
      },
    ],
    [
      /^\/api\/jobs\/([^/]+)\/anchor$/,
      {
        // SPEC 7.2: the hash as soon as the transaction is sent; the same hash for the same job. The wait for the anchor
        // before it (about one block) is inside this request.
        async POST({ req, res, params, query }) {
          noQuery(query);
          if (closing) return refuse(503, 'server is shutting down');
          const id = jobId(params[0]);
          // SPEC 6.4: rate limit per IP on this route too (its own bucket)
          if (o.rateLimit && !o.rateLimit.take(`anchor:${clientKey(req, o.trustProxy ?? false)}`)) {
            res.setHeader('Retry-After', '60');
            return refuse(429, 'too many requests, try again later');
          }
          const info = engine.info(id);
          if (!info) return refuse(404, 'job not found');
          if (!o.anchors) return refuse(503, 'L1 is not configured');
          if (info.status !== 'done' && info.status !== 'failed' && info.status !== 'cancelled') return refuse(409, 'job is not finished');
          // a cancelled or failed job still pays frames in flight: its receipt would be incomplete for good
          if (engine.settling(id)) return refuse(409, 'job is still settling frames');
          let tx_hash: Hex;
          try {
            tx_hash = await o.anchors.anchor(id, engine.history(id));
          } catch (err) {
            log(`anchor of job ${id} failed`, err);
            return refuse(502, 'anchor failed, try again later');
          }
          json(res, 200, { tx_hash } satisfies AnchorResponse);
        },
      },
    ],
    [
      /^\/api\/jobs\/([^/]+)\/(pause|resume|cancel)$/,
      {
        POST({ res, params, query }) {
          noQuery(query);
          const id = jobId(params[0]);
          const r = engine[params[1] as 'pause' | 'resume' | 'cancel'](id);
          if (!r.ok) return refuse(r.error === 'not_found' ? 404 : 409, r.error === 'not_found' ? 'job not found' : 'job is not in a state that allows this');
          json(res, 200, r.value satisfies JobControlResponse);
        },
      },
    ],
    [
      /^\/api\/jobs\/([^/]+)\/refs\/([^/]+)$/,
      {
        // Served only from what the shell took at that attempt's own frame_paid: nothing of an unpaid attempt exists
        // here. With `?h=` that attempt's references or 404; without it the latest paid attempt's.
        async GET({ res, params, query }) {
          const id = jobId(params[0]);
          const k = frameK(params[1]);
          const h = hashParam(query);
          if (forgotten.has(id)) return refuse(404, 'not found');
          const hash = h ?? paidByFrame.get(`${id}|${k}`);
          let held = hash && paidRefs.get(hash);
          if (hash && !held) {
            // The snapshot taken at frame_paid is the only source, unless the attempt passed: such a frame is final
            // and never prepared again, so the current material is still its own. At most one retry a second.
            const a = engine.attempt(id, hash);
            const last = lastRetry.get(hash);
            if (a?.paid && a.k === k && a.verdict === 'PASS' && (last === undefined || clock.now() - last >= REFS_RETRY_MS)) {
              lastRetry.set(hash, clock.now());
              held = takeRefs(id, k, hash);
            }
          }
          if (!held || held.k !== k || held.job !== id) return refuse(404, 'not found');
          const r = await held.refs;
          json(res, 200, { k: r.k, x: r.x, y: r.y, ref_png: r.ref_png, tile_png: r.tile_png } satisfies FrameRefs);
        },
      },
    ],
    [
      /^\/api\/jobs\/([^/]+)\/scene$/,
      {
        async GET({ req, res, params, query }) {
          noQuery(query);
          const w = authWorker(req);
          const id = jobId(params[0]);
          assignedTo(w, id);
          const scene = await o.scenes?.open(id);
          if (!scene) return refuse(404, 'no scene stored for this job');
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': scene.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          scene.body.on('error', () => res.destroy());
          scene.body.pipe(res);
        },
      },
    ],
    [
      /^\/api\/jobs\/([^/]+)\/output\.(zip|mp4)$/,
      {
        async GET({ req, res, params, query }) {
          const id = jobId(params[0]);
          noQuery(query);
          if (!o.output) return refuse(404, 'not found');
          await o.output.serve(id, params[1] as 'zip' | 'mp4', req, res);
        },
      },
    ],
    [
      /^\/api\/frames\/([^/]+)\/([^/]+)$/,
      {
        async PUT({ req, res, params, query }) {
          const w = authWorker(req);
          const id = jobId(params[0]);
          const k = frameK(params[1]);
          noQuery(query);
          assignedTo(w, id, k);
          if (!jobLive(id)) refuse(403, 'job is over');
          if (putting.has(w)) refuse(429, 'an upload of this worker is already in progress');
          const len = req.headers['content-length'];
          if (len !== undefined && !(/^\d{1,12}$/.test(len) && Number(len) <= MAX_BLOB_BYTES)) refuse(413, 'blob too large');
          // the length is not judged: a blob that is not PNG + 16 bytes is stored as is and fails the verdict
          putting.add(w);
          let data: Buffer | null;
          try {
            data = await readBody(req, MAX_BLOB_BYTES);
          } finally {
            putting.delete(w);
          }
          if (!data) return refuse(413, 'blob too large');
          if (!o.blobs.put(id, k, w, data)) return refuse(503, 'blob store is full of frames awaiting a verdict');
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          res.end();
        },
        GET({ res, params, query }) {
          const id = jobId(params[0]);
          const k = frameK(params[1]);
          const a = attemptOf(id, k, hashParam(query));
          const blob = a && o.blobs.read(id, k, a.payment_hash);
          if (!blob) return refuse(404, 'not found');
          res.setTimeout(o.blobIdleMs ?? RESPONSE_IDLE_MS, () => res.destroy());
          send(res, 200, blob, 'application/octet-stream');
        },
      },
    ],
  ];
  // switched off, the rogue route is not in the table: the same 404 as any unknown path, for every method
  const routes = o.rogueRoute === false ? allRoutes.filter(([re]) => !re.test('/api/demo/rogue')) : allRoutes;

  /** SPEC 6.4: the queue is bounded */
  function checkQueue() {
    let waiting = 0;
    for (const id of live) if (engine.info(id)?.status === 'queued') waiting++;
    if (waiting >= (o.maxQueuedJobs ?? MAX_QUEUED_JOBS)) refuse(503, 'the job queue is full, try again later');
  }

  /** a demo scene by its JSON body, or the artist's own file by a parsed multipart upload */
  async function createJob(body: unknown, upload?: ParsedUpload): Promise<CreateJobResponse> {
    let b: Record<string, unknown>;
    let scene: { scene_id: DemoSceneId | 'upload'; frames: number; res: { width: number; height: number }; spp: number } | undefined;
    if (upload) {
      // form fields are strings: numbers by the same rules as JSON ones
      b = Object.fromEntries(['frames', 'price'].flatMap((f) => (upload.fields[f] === undefined ? [] : [[f, /^\d{1,16}$/.test(upload.fields[f]) ? Number(upload.fields[f]) : NaN]])));
      scene = { scene_id: 'upload', frames: MAX_UPLOAD_FRAMES, res: upload.res, spp: upload.spp };
    } else {
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return refuse(400, 'body must be an object');
      b = body as Record<string, unknown>;
      for (const key of Object.keys(b)) if (key !== 'scene_id' && key !== 'frames' && key !== 'price') refuse(400, `unknown field ${clean(key)}`);
      scene = typeof b.scene_id === 'string' ? DEMO_SCENES.find((s) => s.scene_id === b.scene_id) : undefined;
      if (!scene) return refuse(400, 'unknown scene_id');
    }
    const frames = b.frames ?? DEFAULT_JOB_FRAMES;
    if (!Number.isInteger(frames) || (frames as number) < 1 || (frames as number) > scene.frames) refuse(400, `frames must be an integer from 1 to ${scene.frames}`);
    const price = b.price ?? o.price;
    if (!Number.isSafeInteger(price) || (price as number) < 1 || (price as number) > MAX_PRICE_SHANNONS) refuse(400, `price must be an integer from 1 to ${MAX_PRICE_SHANNONS}`);
    if (!canPayPrice(price as number, o.maxFeeShannons)) refuse(400, 'price cannot be paid under the fee maximum');
    checkQueue(); // again: the queue may have filled while the body was read
    // 120 random bits: unguessable, and a restart never reuses an id (the payment agent relies on it)
    const job_id = `j${randomBytes(15).toString('base64url')}`;
    if (upload) o.uploads?.save(job_id, upload.file);
    const spec = { job_id, scene: scene.scene_id, frames: frames as number, price: price as number, spp: scene.spp, res: scene.res, seed: (o.drawSeed ?? ((max) => randomInt(0, max)))(MAX_SEED + 1 - (frames as number)) };
    o.jobCreated?.(job_id, { scene: spec.scene, spp: spec.spp, res: spec.res, seed: spec.seed });
    let r: CreateJobResponse;
    try {
      r = engine.submit(spec);
    } catch (err) {
      if (upload) o.uploads?.remove(job_id);
      throw err;
    }
    live.add(job_id);
    const onBalances = balances?.track(job_id);
    o.replay?.start({ job_id, scene: scene.scene_id, frames: frames as number, price: price as number });
    engine.subscribe(job_id, (e) => {
      o.replay?.event(job_id, e);
      onBalances?.(e);
      if (e.type === 'frame_paid') {
        // the attempt that was just paid is the frame's latest one; its references are taken now, once
        const a = engine.latestAttempt(job_id, e.k);
        if (!a?.paid || paidRefs.has(a.payment_hash)) return;
        const entry = takeRefs(job_id, e.k, a.payment_hash);
        o.replay?.paid(job_id, e.k, a.payment_hash, o.blobs.read(job_id, e.k, a.payment_hash), entry.refs);
        paidByFrame.set(`${job_id}|${e.k}`, a.payment_hash);
      } else if (e.type === 'job_state' && FINAL.includes(e.status)) {
        // nothing of an ended job stays pinned or waits for a frame_ready; paid blobs stay readable, evictable
        o.blobs.finish(job_id);
        live.delete(job_id);
        o.uploads?.remove(job_id); // the scene is only needed while the job runs
        o.jobEnded?.(job_id);
        if (o.output) for (const kind of ['zip', 'mp4'] as const) o.replay?.output?.(job_id, kind, o.output.bytes(job_id, kind));
        const t = setTimeout(() => {
          forgetTimers.delete(t);
          for (const [hash, p] of paidRefs) {
            if (p.job !== job_id) continue;
            paidRefs.delete(hash);
            lastRetry.delete(hash);
            failedLogged.delete(hash);
          }
          for (let k = 0; k < (engine.info(job_id)?.frames ?? 0); k++) paidByFrame.delete(`${job_id}|${k}`);
          forgotten.add(job_id);
          o.output?.forget(job_id);
          o.jobForgotten?.(job_id);
        }, o.refsKeepMs ?? 600_000);
        t.unref();
        forgetTimers.add(t);
      } else if (e.type === 'circuit_breaker') {
        setRogue(e.worker, null, 'automatic');
      }
    });
    return r;
  }

  const server = createServer({ requestTimeout: 60_000, headersTimeout: 15_000 }, async (req, res) => {
    // an unread request body must not keep the connection busy once we have answered
    res.on('finish', () => {
      if (!req.complete) req.destroy();
    });
    try {
      const target = req.url ?? '';
      if (target.length > 2048 || !target.startsWith('/')) return refuse(400, 'bad request');
      const url = new URL(target, 'http://localhost');
      for (const [re, handlers] of routes) {
        const m = re.exec(url.pathname);
        if (!m) continue;
        const method = req.method ?? '';
        const h = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
        if (!h) {
          res.setHeader('Allow', Object.keys(handlers).join(', '));
          return refuse(405, 'method not allowed');
        }
        return await h({ req, res, query: url.searchParams, params: m.slice(1) });
      }
      refuse(404, 'not found');
    } catch (err) {
      if (err instanceof HttpError) {
        if (!res.headersSent) res.setHeader('Connection', 'close');
        return json(res, err.status, { error: err.message } satisfies ApiError);
      }
      log('request failed', err);
      if (!res.headersSent) res.setHeader('Connection', 'close');
      json(res, 500, { error: 'internal error' } satisfies ApiError);
      if (res.headersSent && !res.writableEnded) res.destroy();
    }
  });

  // ---- WebSockets ----
  const browserWss = new WebSocketServer({ noServer: true, maxPayload: BROWSER_WS_MAX_PAYLOAD });
  const workerWss = new WebSocketServer({ noServer: true, maxPayload: WORKER_WS_MAX_PAYLOAD });
  const sockets = new Set<WebSocket>();
  const alive = new WeakSet<WebSocket>();
  let browsers = 0;
  const browsersOf = new Map<string, number>();
  let unauthenticated = 0;
  const perAddress = new Map<string, number>();
  const bump = (addr: string, d: number) => perAddress.set(addr, (perAddress.get(addr) ?? 0) + d);

  const beat = setInterval(() => {
    for (const ws of sockets) {
      if (!alive.has(ws)) {
        ws.terminate(); // did not answer the last ping
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, heartbeatMs);
  beat.unref();

  const track = (ws: WebSocket) => {
    sockets.add(ws);
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('error', (err) => log('socket error', err));
    ws.once('close', () => sockets.delete(ws));
  };

  function onBrowser(ws: WebSocket, id: string) {
    track(ws);
    browsers++;
    browsersOf.set(id, (browsersOf.get(id) ?? 0) + 1);
    let dead = false;
    const sub: { off?: () => void } = {}; // set after subscribe returns: the history is replayed before that
    const drop = (code: number, why: string) => {
      if (dead) return;
      dead = true;
      sub.off?.();
      ws.close(code, why);
    };
    // the engine calls this synchronously with the whole history, then for each live event; it never waits for us
    sub.off = engine.subscribe(id, (e: JobEvent) => {
      if (dead || ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > maxBuffered) {
        dead = true;
        sub.off?.();
        return ws.terminate(); // slow or dead reader: dropped, the browser reconnects and gets the history again
      }
      ws.send(JSON.stringify(e));
    });
    if (dead) sub.off?.();
    ws.on('message', () => drop(1008, 'no messages expected'));
    ws.once('close', () => {
      browsers--;
      if (browsersOf.get(id) === 1) browsersOf.delete(id);
      else browsersOf.set(id, (browsersOf.get(id) ?? 1) - 1);
      dead = true;
      sub.off?.();
    });
  }

  function onWorker(ws: WebSocket, headerWorker: WorkerId | undefined, addr: string) {
    track(ws);
    unauthenticated++;
    bump(addr, 1);
    let silent = true; // counted against the pre-hello caps until hello or close
    const speak = () => {
      if (!silent) return;
      silent = false;
      unauthenticated--;
      bump(addr, -1);
    };
    let worker: WorkerId | undefined;
    const deny = (why: string) => ws.close(1008, why);
    const timer = setTimeout(() => deny('hello timeout'), helloTimeoutMs);
    ws.on('message', (data, isBinary) => {
      try {
        if (isBinary) return ws.close(1003, 'text only');
        let msg: unknown;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return deny('bad message');
        }
        if (!isWorkerMessage(msg)) return deny('bad message');
        if (!worker) {
          if (msg.type !== 'hello') return deny('hello first');
          const w = workerOfToken(msg.token);
          if (!w || w !== msg.worker || (headerWorker && headerWorker !== w) || msg.node_id.toLowerCase() !== o.workerNodes[w].toLowerCase()) {
            log(`hello refused for ${clean(msg.worker)}`);
            return deny('hello refused');
          }
          // a second connection of a worker is refused, the first keeps its frame (a stolen token cannot take it over)
          if (conns.has(w)) return deny('worker already connected');
          worker = w;
          conns.set(w, ws);
          speak();
          clearTimeout(timer);
          sendTo(w, rogueMsg(w)); // after every hello, null too
          engine.workerConnected(w);
          return;
        }
        if (msg.type === 'hello') return deny('already said hello');
        if (msg.type === 'frame_error') {
          engine.onWorkerMessage(worker, { ...msg, error: clean(msg.error) });
          return;
        }
        if (msg.nonce.length !== 26 || msg.aad.length > 256 || msg.invoice.length > MAX_INVOICE_CHARS) return deny('bad message');
        if (assigned.get(worker)?.job !== msg.job_id || assigned.get(worker)?.k !== msg.k) return; // not its frame: stale, ignored
        if (!jobLive(msg.job_id)) return;
        const claim = o.blobs.claim(msg.job_id, msg.k, worker, msg.invoice);
        // a repeat within one assignment: the first frame_ready is already being handled, nobody waits for this one
        if (claim === 'duplicate') {
          const a = assigned.get(worker);
          if (a && !a.warned) log(`worker ${worker} repeated frame_ready of job ${msg.job_id} frame ${msg.k}: ignored`);
          if (a) a.warned = true;
          return;
        }
        // no blob uploaded: the frame goes back to the queue as a worker error, nothing is paid
        if (claim === 'none') return engine.onWorkerMessage(worker, { type: 'frame_error', job_id: msg.job_id, k: msg.k, error: 'frame_ready without an uploaded blob' });
        o.replay?.measured?.(msg.job_id, msg.k, worker, msg.render_ms ?? 0, msg.encrypt_ms ?? 0);
        engine.onWorkerMessage(worker, msg);
      } catch (err) {
        log('worker message failed', err);
        ws.close(1011, 'internal error');
      }
    });
    ws.once('close', () => {
      clearTimeout(timer);
      speak();
      if (!worker) return;
      if (conns.get(worker) !== ws) return;
      conns.delete(worker);
      assigned.delete(worker);
      engine.workerDisconnected(worker);
    });
  }

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => {});
    const no = (status: number) => socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    try {
      const target = req.url ?? '';
      if (req.method !== 'GET' || target.length > 2048 || !target.startsWith('/')) return no(400);
      const { pathname, search } = new URL(target, 'http://localhost');
      const watch = /^\/ws\/jobs\/([^/]+)$/.exec(pathname);
      if (watch) {
        const id = watch[1]!;
        if (search || !JOB_ID.test(id)) return no(400);
        if (!engine.info(id)) return no(404);
        if (browsers >= MAX_BROWSER_SOCKETS || (browsersOf.get(id) ?? 0) >= MAX_BROWSER_SOCKETS_PER_JOB) return no(503);
        return browserWss.handleUpgrade(req, socket, head, (ws) => onBrowser(ws, id));
      }
      if (pathname === '/ws/worker' && !search) {
        // a client that can set headers is checked here (401 before the upgrade); the browser-style WebSocket of
        // the worker cannot, its token is checked in `hello` and the socket stays mute until then
        const t = bearer(req);
        const headerWorker = t ? workerOfToken(t) : undefined;
        if (t !== undefined && !headerWorker) return no(401);
        if (headerWorker && conns.has(headerWorker)) return no(409);
        const addr = req.socket.remoteAddress ?? '?';
        if (unauthenticated >= MAX_UNAUTHENTICATED_SOCKETS || (perAddress.get(addr) ?? 0) >= MAX_UNAUTHENTICATED_PER_ADDRESS) return no(503);
        return workerWss.handleUpgrade(req, socket, head, (ws) => onWorker(ws, headerWorker, addr));
      }
      no(404);
    } catch (err) {
      log('upgrade failed', err);
      no(500);
    }
  });

  return {
    coordinator: engine,
    listen: (port = 0, host = '127.0.0.1') =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve(server.address() as AddressInfo);
        });
      }),
    async close() {
      closing = true;
      clearInterval(beat);
      for (const t of forgetTimers) clearTimeout(t);
      for (const t of rogueTimers.values()) clearTimeout(t);
      balances?.stop();
      const closed = [...sockets].map((ws) => new Promise<void>((r) => ws.once('close', () => r())));
      for (const ws of sockets) ws.close(1001, 'server shutting down');
      // a peer that does not answer the close frame is cut after a short grace
      let grace: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(closed), new Promise((r) => (grace = setTimeout(r, 500)))]);
      clearTimeout(grace);
      for (const ws of sockets) ws.terminate();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
    setRogue,
  };
}
