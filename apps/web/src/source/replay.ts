import type { FrameRefs, JobEvent, ReplayManifest } from '@framemesh/protocol';
import { ok, type FetchFn, type JobSource } from './types.ts';

export const MAX_PAUSE_MS = 1500;

export interface ReplayOptions {
  /** например `/replay/run-1` */
  base: string;
  fetch: FetchFn;
  /** множитель скорости, по умолчанию 1 */
  speed?: number;
  /** уже начатая загрузка /replay/index.json (сессия берёт из неё default); без неё источник загрузит сам */
  index?: Promise<ReplayIndex | null>;
}

export interface ReplayIndex {
  default?: unknown;
  /** какие файлы результата есть у записи: { "<run>": ["mp4", "zip"] } */
  outputs?: Record<string, unknown>;
  /** только у результата сбоя загрузки (сеть, 5xx, не JSON); у отсутствующего индекса (404, html) — null */
  error?: string;
}

/** /replay/index.json; null — индекса нет (404, html-заглушка), `{ error }` — не удалось загрузить (сеть, 5xx, не JSON). */
export const fetchReplayIndex = (fetch: FetchFn): Promise<ReplayIndex | null> =>
  fetch('/replay/index.json')
    .then(async (res) => {
      if (res.status === 404 || res.headers.get('content-type')?.includes('text/html')) return null;
      if (!res.ok) return { error: `/replay/index.json: HTTP ${res.status}` };
      return (await res.json()) as ReplayIndex | null;
    })
    .catch((e: unknown): ReplayIndex => ({ error: e instanceof Error ? e.message : String(e) }));

export function createReplaySource({ base, fetch, speed = 1, index }: ReplayOptions): JobSource & { manifest(): Promise<ReplayManifest>; outputs(): Promise<string[]> } {
  // Vite dev на несуществующий путь отдаёт index.html с 200: html или не разобрался -> «запись не найдена»
  const notFound = () => new Error(`Replay recording not found: ${base}`);
  const isHtml = (res: Response) => !!res.headers.get('content-type')?.includes('text/html');
  const text = async (name: string) => {
    const res = await fetch(`${base}/${name}`);
    if (res.status === 404 || isHtml(res)) throw notFound();
    return (await ok(res)).text();
  };
  const parse = <T>(s: string): T => {
    try {
      return JSON.parse(s) as T;
    } catch {
      throw notFound();
    }
  };
  // один manifest.json на источник: network() и сессия читают общий промис
  let manifestP: Promise<ReplayManifest> | undefined;
  const manifest = () => (manifestP ??= text('manifest.json').then((s) => parse<ReplayManifest>(s)));
  // какие файлы результата есть у записи: index.outputs[<run>] (HEAD по output.* на настоящем сервере даёт 404 в Console)
  const outputs = async () => {
    const list = (await (index ??= fetchReplayIndex(fetch)))?.outputs?.[decodeURIComponent(base.slice(base.lastIndexOf('/') + 1))];
    return Array.isArray(list) ? list.filter((f): f is string => typeof f === 'string') : [];
  };
  return {
    manifest,
    outputs,
    subscribe(onEvent, onError) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      (async () => {
        const events = eventLines(await text('events.jsonl')).map((l) => parse<JobEvent>(l));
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
        stopped = true;
        clearTimeout(timer);
      };
    },
    async blob(_k, payment_hash) {
      const res = await fetch(`${base}/blobs/${payment_hash}.bin`);
      if (isHtml(res)) throw notFound();
      await ok(res);
      return new Uint8Array(await res.arrayBuffer());
    },
    async refs(_k, payment_hash) {
      const res = await fetch(`${base}/refs/${payment_hash}.json`);
      if (res.status === 404) return null;
      if (isHtml(res)) throw notFound();
      return (await (await ok(res)).json()) as FrameRefs;
    },
    async network() {
      return (await manifest()).network;
    },
  };
}

/** Непустые строки events.jsonl. Обрезанную последнюю строку (coordinator не дописал запись) пропускает. */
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
