import type { FrameRefs, JobEvent, ReplayIndex, ReplayManifest } from '@framemesh/protocol';
import { INFO_TIMEOUT_MS, SOURCE_TIMEOUT_MS, TIMEOUT_MESSAGE, createLimiter, checkHash, ok, withTimeout, type FetchFn, type JobSource } from './types.ts';

export const MAX_PAUSE_MS = 1500;

export interface ReplayOptions {
  /** e.g. `/replay/run-1` */
  base: string;
  fetch: FetchFn;
  /** speed multiplier, default 1 */
  speed?: number;
  /** an already started /replay/index.json load (the session takes default from it); without it the source loads it itself */
  index?: Promise<ReplayIndexResult>;
}

/** Index load outcome: `{ index }`, `{ error }` (network, non-ok other than 404, not JSON) or null: no index (404, html stub with 200). */
export type ReplayIndexResult = { index: ReplayIndex | null } | { error: string } | null;

const FILES = ['mp4', 'zip'];

/** Raw (untrusted) index JSON -> checked ReplayIndex; null: not an object. No default string -> '' (resolveRun reads it as "no recording"); unknown keys are kept as is, outputs keep only mp4/zip. */
const parseIndex = (raw: unknown): ReplayIndex | null => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { default: def, outputs } = raw as { default?: unknown; outputs?: unknown };
  const index: ReplayIndex = { ...raw, default: typeof def === 'string' ? def : '' };
  delete index.outputs;
  if (typeof outputs === 'object' && outputs !== null && !Array.isArray(outputs))
    index.outputs = Object.fromEntries(
      Object.entries(outputs).map(([run, list]) => [run, (Array.isArray(list) ? list : []).filter((f): f is 'mp4' | 'zip' => FILES.includes(f))]),
    );
  return index;
};

export const fetchReplayIndex = (fetchFn: FetchFn = fetch): Promise<ReplayIndexResult> =>
  withTimeout(INFO_TIMEOUT_MS, async (signal): Promise<ReplayIndexResult> => {
    const res = await fetchFn('/replay/index.json', { signal });
    if (res.status === 404 || (res.ok && res.headers.get('content-type')?.includes('text/html'))) return null;
    if (!res.ok) return { error: `/replay/index.json: HTTP ${res.status}` };
    return { index: parseIndex(await res.json()) };
  }).catch((e: unknown): ReplayIndexResult => ({ error: e instanceof Error ? e.message : String(e) }));

/** Index from the load outcome; null: absent or failed to load. */
export const indexOf = (r: ReplayIndexResult): ReplayIndex | null => (r && 'index' in r ? r.index : null);

export function createReplaySource({ base, fetch, speed = 1, index }: ReplayOptions): JobSource & { manifest(): Promise<ReplayManifest>; outputs(): Promise<string[]> } {
  const limit = createLimiter();
  const ac = new AbortController(); // unsubscribe aborts the source's requests: in flight and queued
  // Vite dev serves index.html with 200 for a missing path: html or unparsable -> "recording not found"
  const notFound = () => new Error(`Replay recording not found: ${base}`);
  const isHtml = (res: Response) => !!res.headers.get('content-type')?.includes('text/html');
  // a hung request is a session error naming the file, not a blank screen
  const text = (name: string, ms: number) =>
    withTimeout(ms, async (signal) => {
      const res = await fetch(`${base}/${name}`, { signal });
      if (res.status === 404 || isHtml(res)) throw notFound();
      return (await ok(res)).text();
    }, ac.signal).catch((e: Error) => {
      throw e.message === TIMEOUT_MESSAGE ? new Error(`${base}/${name}: request timed out`) : e;
    });
  const parse = <T>(s: string): T => {
    try {
      return JSON.parse(s) as T;
    } catch {
      throw notFound();
    }
  };
  // one manifest.json per source: all calls share one promise
  let manifestP: Promise<ReplayManifest> | undefined;
  const manifest = () => (manifestP ??= text('manifest.json', INFO_TIMEOUT_MS).then((s) => parse<ReplayManifest>(s)));
  // which output files the recording has: index.outputs[<run>] (HEAD on output.* on the real server logs a 404 in Console)
  const outputs = async () => {
    const list = indexOf(await (index ??= fetchReplayIndex(fetch)))?.outputs?.[decodeURIComponent(base.slice(base.lastIndexOf('/') + 1))];
    return Array.isArray(list) ? list : [];
  };
  return {
    manifest,
    outputs,
    subscribe(onEvent, onError) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      (async () => {
        const events = eventLines(await text('events.jsonl', SOURCE_TIMEOUT_MS)).map((l) => parse<JobEvent>(l));
        if (stopped) return;
        onEvent({ type: 'reset' });
        const play = (i: number) => {
          if (stopped || i >= events.length) return;
          onEvent(events[i]!);
          const next = events[i + 1];
          if (next) {
            const gap = Math.max(0, (next.ts - events[i]!.ts) / speed);
            timer = setTimeout(() => play(i + 1), Math.min(gap, MAX_PAUSE_MS));
          }
        };
        play(0);
      })().catch((e: Error) => {
        if (!stopped) onError?.(e);
      });
      return () => {
        ac.abort();
        stopped = true;
        clearTimeout(timer);
      };
    },
    async blob(_k, payment_hash) {
      const url = `${base}/blobs/${checkHash(payment_hash)}.bin`;
      return limit(() => withTimeout(SOURCE_TIMEOUT_MS, async (signal) => {
        const res = await fetch(url, { signal });
        if (isHtml(res)) throw notFound();
        await ok(res);
        return new Uint8Array(await res.arrayBuffer());
      }, ac.signal));
    },
    async refs(_k, payment_hash) {
      const url = `${base}/refs/${checkHash(payment_hash)}.json`;
      return limit(() => withTimeout(SOURCE_TIMEOUT_MS, async (signal) => {
        const res = await fetch(url, { signal });
        if (res.status === 404) return null;
        if (isHtml(res)) throw notFound();
        return (await (await ok(res)).json()) as FrameRefs;
      }, ac.signal));
    },
  };
}

/** Non-empty lines of events.jsonl. Skips a truncated last line (coordinator did not finish writing it). */
export function eventLines(raw: string): string[] {
  const lines = raw.split('\n').filter((l) => l.trim());
  if (raw.endsWith('\n') || !lines.length) return lines;
  try {
    JSON.parse(lines.at(-1)!);
  } catch {
    lines.pop();
  }
  return lines;
}
