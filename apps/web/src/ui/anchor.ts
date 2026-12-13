import type { AnchorInfo, AnchorResponse, JobInfo } from '@framemesh/protocol';

type FetchFn = typeof fetch;

export const explorerUrl = (template: string, tx: string) => template.replace('{tx}', tx);

export async function postAnchor(jobId: string, fetchFn: FetchFn = fetch): Promise<AnchorResponse> {
  const res = await fetchFn(`/api/jobs/${encodeURIComponent(jobId)}/anchor`, { method: 'POST' });
  if (!res.ok) throw new Error(`anchor: HTTP ${res.status}`);
  return res.json();
}

/** Опрашивает GET /api/jobs/:id каждые intervalMs до anchor.status === 'committed'. Возвращает stop. */
export function pollAnchor(
  jobId: string,
  onUpdate: (a: AnchorInfo) => void,
  onError: (e: Error) => void,
  { fetchFn = fetch, intervalMs = 3000 }: { fetchFn?: FetchFn; intervalMs?: number } = {},
): () => void {
  let stopped = false;
  const tick = async () => {
    try {
      const res = await fetchFn(`/api/jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok) throw new Error(`job: HTTP ${res.status}`);
      const { anchor }: JobInfo = await res.json();
      if (stopped) return;
      if (anchor) onUpdate(anchor);
      if (anchor?.status === 'committed') stop();
    } catch (e) {
      if (!stopped) onError(e instanceof Error ? e : new Error(String(e)));
    }
  };
  const timer = setInterval(tick, intervalMs);
  const stop = () => {
    stopped = true;
    clearInterval(timer);
  };
  return stop;
}

/** Файлы записи Replay, которые реально лежат рядом (HEAD). */
export async function replayOutputs(base: string, fetchFn: FetchFn = fetch): Promise<{ mp4: boolean; zip: boolean }> {
  const has = (name: string) => fetchFn(`${base}/${name}`, { method: 'HEAD' }).then((r) => r.ok && !r.headers.get('content-type')?.includes('text/html'), () => false);
  const [mp4, zip] = await Promise.all([has('output.mp4'), has('output.zip')]);
  return { mp4, zip };
}
