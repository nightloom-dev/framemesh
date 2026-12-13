import type { FrameRefs, JobEvent, ReplayManifest } from '@framemesh/protocol';
import type { FetchFn, JobSource } from './types.ts';

export const MAX_PAUSE_MS = 1500;

export interface ReplayOptions {
  /** например `/replay/run-1` */
  base: string;
  fetch: FetchFn;
  /** множитель скорости, по умолчанию 1 */
  speed?: number;
}

async function ok(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(`${res.url || 'request'}: HTTP ${res.status}`);
  return res;
}

export function createReplaySource({ base, fetch, speed = 1 }: ReplayOptions): JobSource {
  const manifest = async () => (await (await ok(await fetch(`${base}/manifest.json`))).json()) as ReplayManifest;
  return {
    subscribe(onEvent, onError) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      (async () => {
        const text = await (await ok(await fetch(`${base}/events.jsonl`))).text();
        const events = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as JobEvent);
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
      })().catch((e: Error) => onError?.(e));
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
    async blob(_k, payment_hash) {
      const res = await ok(await fetch(`${base}/blobs/${payment_hash}.bin`));
      return new Uint8Array(await res.arrayBuffer());
    },
    async refs(_k, payment_hash) {
      const res = await fetch(`${base}/refs/${payment_hash}.json`);
      if (res.status === 404) return null;
      return (await (await ok(res)).json()) as FrameRefs;
    },
    async network() {
      return (await manifest()).network;
    },
  };
}
